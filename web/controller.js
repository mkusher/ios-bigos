// Page side of docs/spec/03-bridge.md. Open index.html?autostart to boot without a native host;
// ?jit=0, ?threshold=N, ?memory=N and ?tb=N override the defaults.
const DEFAULTS = { memoryMiB: 128, tbCacheMiB: 64, jit: { enabled: true, threshold: 1500, maxInstances: 12000 } };
// Order matches the enum in engine/patches/0001-*.patch.
const STATS = ['tbExecTci', 'tbExecWasm', 'modulesCompiled', 'moduleBytes', 'compileNs', 'compileFailures',
  'instancesEvicted', 'instancesCollected', 'liveInstances'];

const statusEl = document.getElementById('status');
const listeners = new Set();
let engine = null, startedAt = 0, started = false, heapTimer = 0;

function post(message) {
  globalThis.webkit?.messageHandlers?.vm?.postMessage(message);
  for (const f of listeners) f(message);
}

function fail(code, error) {
  clearInterval(heapTimer);
  const detail = String(error?.message ?? error);
  statusEl.textContent = `${code}: ${detail}`;
  post({ type: 'error', code, detail });
}

// The native app shows its own status and counters.
statusEl.hidden = Boolean(globalThis.webkit?.messageHandlers?.vm);

const term = new Terminal({ fontSize: 13, scrollback: 5000 });
const fit = new FitAddon.FitAddon();
term.loadAddon(fit);
term.open(document.getElementById('terminal'));
fit.fit();
addEventListener('resize', () => fit.fit());

// Keep a plain copy of the serial output so tests do not have to scrape the terminal.
let output = '';
const decoder = new TextDecoder();
const termWrite = term.write.bind(term);
term.write = (data, done) => {
  if (!output && data.length) {
    document.getElementById('brand')?.remove();
    post({ type: 'state', state: 'running' });
  }
  output += typeof data === 'string' ? data : decoder.decode(data, { stream: true });
  termWrite(data, done);
};
const { master, slave } = openpty();
term.loadAddon(master);

function caps() {
  const wasm = typeof WebAssembly === 'object';
  return {
    webAssembly: wasm,
    crossOriginIsolated: globalThis.crossOriginIsolated === true,
    sharedArrayBuffer: typeof SharedArrayBuffer === 'function',
    memory64: wasm && WebAssembly.validate(new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 5, 3, 1, 4, 1])),
    jspi: wasm && typeof WebAssembly.Suspending === 'function',
    hardwareConcurrency: navigator.hardwareConcurrency,
  };
}

function inRange(name, value, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) throw new RangeError(`${name} must be ${min}..${max}`);
  return value;
}

// Guest RAM and the TB cache live in the 384 MiB wasm memory set by engine/patches/0002-*.patch.
function qemuArgs(c) {
  return [
    '-M', 'pc', '-nographic', '-vga', 'none', '-nic', 'none', '-smp', '1',
    '-m', `${inRange('memoryMiB', c.memoryMiB, 64, 192)}M`,
    '-accel', `tcg,tb-size=${inRange('tbCacheMiB', c.tbCacheMiB, 16, 64)}`,
    '-L', '/firmware', '-kernel', '/kernel.img',
    '-drive', 'if=virtio,format=raw,file=/rootfs.bin',
    '-append', 'console=ttyS0 root=/dev/vda rw loglevel=7 panic=-1', '-no-reboot',
  ];
}

// WebKit counts the shared wasm memory into this page's JS heap too, so garbage from terminal and socket traffic piles
// up for minutes. Dropping a large, untouched buffer regularly makes a collection due. Same trick as engine patch P4.
function keepHeapSmall() {
  return setInterval(() => {
    try { new ArrayBuffer(768 * 2 ** 20); } catch { /* Out of address space: a collection is due anyway. */ }
  }, 100);
}

// xterm-pty's own poll waits on the terminal alone, which would stall QEMU's main loop: it also has to wake up
// for pipes written by the vCPU thread. Report readiness through Emscripten's callback instead.
function pollTerminal() {
  const waiting = new Set();
  slave.onReadable(() => { const ready = [...waiting]; waiting.clear(); for (const notify of ready) notify(); });
  return (stream, timeout, notify) => {
    if (slave.readable) return 1; // POLLIN
    if (notify) {
      notify.registerCleanupFunc(() => waiting.delete(notify));
      waiting.add(notify);
    }
    return 0;
  };
}

async function start(config = {}) {
  if (started) throw new Error('already started');
  const c = { ...DEFAULTS, ...config, jit: { ...DEFAULTS.jit, ...config.jit } };
  const args = qemuArgs(c);
  inRange('jit.threshold', c.jit.threshold, 1, 1e9);
  inRange('jit.maxInstances', c.jit.maxInstances, 2, 12000);
  const cap = caps();
  if (!cap.webAssembly || !cap.crossOriginIsolated || !cap.sharedArrayBuffer) {
    fail('unsupported', JSON.stringify(cap));
    throw new Error('unsupported');
  }
  started = true;
  startedAt = performance.now();
  statusEl.textContent = 'loading';
  try {
    const get = async (url) => {
      const r = await fetch(url);
      if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
      return r;
    };
    const manifest = await (await get('engine/manifest.json')).json();
    const guestFiles = Object.keys(manifest.files).filter((n) => !n.startsWith('qemu-system'));
    const totalBytes = guestFiles.reduce((sum, n) => sum + manifest.files[n].bytes, 0);
    let loadedBytes = 0;
    const files = await Promise.all(guestFiles.map(async (name) => {
      const data = new Uint8Array(await (await get(`engine/${name}`)).arrayBuffer());
      loadedBytes += data.length;
      post({ type: 'progress', loadedBytes, totalBytes });
      return [name, data];
    }));
    const { default: createEngine } = await import('./engine/qemu-system-x86_64.js');
    heapTimer = keepHeapSmall();
    post({ type: 'state', state: 'booting' });
    statusEl.textContent = 'booting';
    const module = {
      arguments: args,
      pty: slave,
      preRun: [(m) => {
        m.TTY.stream_ops.poll = pollTerminal();
        m.FS.mkdir('/firmware');
        for (const [name, data] of files) m.FS.writeFile(`/${name}`, data);
      }],
      onRuntimeInitialized() {
        module._bigos_jit_configure(c.jit.enabled ? 1 : 0, c.jit.threshold, c.jit.maxInstances);
        engine = module;
      },
      onAbort: (what) => fail('engine_abort', what),
      onExit: (code) => { clearInterval(heapTimer); post({ type: 'state', state: 'stopped', code }); },
      printErr: (line) => console.error(line),
    };
    createEngine(module).catch((e) => fail('engine_abort', e));
  } catch (e) {
    fail('load_failed', e);
    throw e;
  }
}

function stats() {
  if (!engine) return null;
  const s = { uptimeMs: Math.round(performance.now() - startedAt) };
  STATS.forEach((name, i) => { s[name] = engine._bigos_jit_stat(i); });
  s.compileMs = Math.round(s.compileNs / 1e6);
  delete s.compileNs;
  return s;
}

setInterval(() => {
  const s = stats();
  if (!s) return;
  post({ type: 'stats', stats: s });
  statusEl.textContent = `${Math.round(s.uptimeMs / 1000)}s  JIT: ${s.modulesCompiled} modules, ${(s.moduleBytes / 2 ** 20).toFixed(1)} MiB, `
    + `${s.compileMs} ms compiling, ${s.liveInstances} live, ${s.instancesEvicted} evicted`;
}, 1000);

window.bigos = {
  start, stats, caps,
  sendText: (text) => term.input(text),
  get output() { return output; },
  onMessage: (f) => { listeners.add(f); return () => listeners.delete(f); },
};

post({ type: 'hello', protocol: 1, caps: caps() });

const q = new URLSearchParams(location.search);
if (q.has('autostart')) {
  const num = (k, d) => (q.has(k) ? Number(q.get(k)) : d);
  start({
    memoryMiB: num('memory', DEFAULTS.memoryMiB),
    tbCacheMiB: num('tb', DEFAULTS.tbCacheMiB),
    jit: { enabled: q.get('jit') !== '0', threshold: num('threshold', DEFAULTS.jit.threshold) },
  }).catch(() => {});
}
