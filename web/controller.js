// Page side of docs/spec/03-bridge.md. Open index.html?autostart to boot without a native host;
// ?jit=0, ?threshold=N, ?memory=N and ?tb=N override the defaults.
const DEFAULTS = { memoryMiB: 128, tbCacheMiB: 64, jit: { enabled: true, threshold: 1500, maxInstances: 12000 } };
// Order matches the enum in engine/patches/0001-*.patch.
const STATS = ['tbExecTci', 'tbExecWasm', 'modulesCompiled', 'moduleBytes', 'compileNs', 'compileFailures',
  'instancesEvicted', 'instancesCollected', 'liveInstances'];

const statusEl = document.getElementById('status');
const listeners = new Set();
let engine = null, startedAt = 0, started = false, failed = false, heapTimer = 0;

function post(message) {
  globalThis.webkit?.messageHandlers?.vm?.postMessage(message);
  for (const f of listeners) f(message);
}

// One cause can surface twice, e.g. as an abort and as a rejected promise. Only the first counts.
function fail(code, error) {
  if (failed) return;
  failed = code !== 'bad_config'; // The only failure that leaves the page usable.
  clearInterval(heapTimer);
  const detail = String(error?.message ?? error);
  if (/\bOOM\b|out of memory|allocat\w* .*memory/i.test(detail)) code = 'out_of_memory';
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

// A plain copy of the serial output, for boot scripts and tests. Holds at least the last OUTPUT_KEPT characters.
// Positions count from the start of the session, so they stay valid when old text is dropped.
const OUTPUT_KEPT = 2 ** 20;
let output = '', outputStart = 0;

function findOutput(text, from = 0) {
  const i = output.indexOf(text, Math.max(0, from - outputStart));
  return i < 0 ? -1 : outputStart + i + text.length;
}

const readOutput = (from, to = Infinity) => output.slice(Math.max(0, from - outputStart), Math.max(0, to - outputStart));

const decoder = new TextDecoder();
const termWrite = term.write.bind(term);
term.write = (data, done) => {
  if (!output && data.length) { // Trimming never empties it.
    document.getElementById('brand')?.remove();
    post({ type: 'state', state: 'running' });
  }
  output += typeof data === 'string' ? data : decoder.decode(data, { stream: true });
  if (output.length > 2 * OUTPUT_KEPT) {
    outputStart += output.length - OUTPUT_KEPT;
    output = output.slice(-OUTPUT_KEPT);
  }
  runScript();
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

function matching(name, value, pattern) {
  if (typeof value !== 'string' || !pattern.test(value)) throw new RangeError(`${name} must match ${pattern}`);
  return value;
}

function list(name, value, max) {
  if (!Array.isArray(value) || value.length > max) throw new RangeError(`${name} must be a list of at most ${max}`);
  return value;
}

const NAME = /^[a-z0-9-]{1,31}$/;
const port = (name, value) => inRange(name, value, 1024, 65535);
const unique = (name, values) => { if (new Set(values).size !== values.length) throw new RangeError(`${name} must be unique`); };

// QEMU separates options with commas, so every value from the configuration is checked before it goes into one (B2).
function qemuArgs(c) {
  const boot = c.boot ?? { kernel: 'bundled', shares: [] }, disks = list('disks', c.disks ?? [], 8);
  const args = [
    '-M', 'pc', '-nographic', '-vga', 'none', '-smp', '1',
    '-m', `${c.memoryMiB}M`,
    '-accel', `tcg,tb-size=${inRange('tbCacheMiB', c.tbCacheMiB, 16, 64)}`,
    '-L', '/firmware', '-no-reboot',
  ];
  let order = [];
  if (boot.kernel === 'bundled') {
    const shares = list('boot.shares', boot.shares ?? [], 8).map((s) => matching('boot.shares', s, NAME));
    unique('boot.shares', shares);
    args.push(
      '-kernel', '/kernel.img',
      '-drive', 'if=virtio,format=raw,file=/rootfs.bin',
      '-append', 'console=ttyS0 root=/dev/vda rw loglevel=7 panic=-1',
    );
    if (shares.length) args[args.length - 1] += ` bigos.shares=${shares.join(',')}`;
  } else {
    order = list('boot.order', boot.order, 2);
    order.forEach((kind) => matching('boot.order', kind, /^(disk|cdrom)$/));
    unique('boot.order', order);
    if (!disks.some((d) => order.includes(d.kind))) throw new RangeError('boot.order must name an attached disk');
    for (const step of list('boot.script', boot.script ?? [], 32)) {
      matching('boot.script.expect', step.expect, /^[^]{1,200}$/);
      matching('boot.script.send', step.send, /^[^]{0,1000}$/);
    }
  }
  if (c.token !== undefined || disks.length || c.network || c.control) matching('token', c.token, /^[0-9a-f]{64}$/);
  unique('disks.id', disks.map((d) => d.id));
  // Lower numbers boot first. The firmware also needs to tell two disks of the same kind apart.
  const bootIndex = new Map(order.flatMap((kind) => disks.filter((d) => d.kind === kind)).map((d, i) => [d, i + 1]));
  for (const [i, d] of disks.entries()) {
    const id = matching('disks.id', d.id, NAME), node = `disk-${id}`;
    const device = { disk: 'virtio-blk-pci', cdrom: 'ide-cd' }[matching('disks.kind', d.kind, /^(disk|cdrom)$/)];
    if (typeof d.readOnly !== 'boolean') throw new RangeError('disks.readOnly must be true or false');
    args.push(
      '-blockdev', `driver=nbd,node-name=${node},server.type=inet,server.host=127.0.0.1,server.port=${port('disks.port', d.port)},`
        + `export=${id},reconnect-delay=30,read-only=${d.readOnly || d.kind === 'cdrom' ? 'on' : 'off'}`,
      '-device', `${device},drive=${node}${bootIndex.has(d) ? `,bootindex=${bootIndex.get(d)}` : ''}`
        // Linux names disks by slot, and the bundled guest's own has to stay /dev/vda.
        + (boot.kernel === 'bundled' && d.kind === 'disk' ? `,addr=0x${(0x10 + i).toString(16)}` : ''),
    );
  }
  if (c.network) {
    args.push(
      '-netdev', `stream,id=net0,server=off,addr.type=inet,addr.host=127.0.0.1,addr.port=${port('network.port', c.network.port)},reconnect-ms=1000`,
      '-device', `virtio-net-pci,netdev=net0,mac=${matching('network.mac', c.network.mac, /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/i)},romfile=`,
    );
  } else args.push('-nic', 'none');
  if (c.control) {
    args.push(
      '-chardev', `socket,id=control,server=off,host=127.0.0.1,port=${port('control.port', c.control.port)},reconnect-ms=1000`,
      '-mon', 'chardev=control,mode=control',
    );
  }
  return args;
}

// Emscripten's sockets answer a poll but do not wake one that already waits, so a QEMU thread without timers of its own,
// such as the one for the control connection, would never notice incoming data. Same callback as in pollTerminal.
function wakeSocketPolls(m, sockets) {
  const waiting = new WeakMap(); // Socket node → callbacks
  const createStream = m.FS.createStream, polls = new WeakMap(); // Original stream_ops → the ones with our poll
  m.FS.createStream = (...args) => {
    const stream = createStream(...args), ops = stream.stream_ops;
    if (!stream.node?.sock) return stream;
    sockets.add(stream.node.sock);
    if (!polls.has(ops)) {
      polls.set(ops, { ...ops, poll(s, timeout, notify) {
        if (notify) { // Even if there is a result: a socket is nearly always writable, which the caller may not be waiting for.
          if (!waiting.has(s.node)) waiting.set(s.node, new Set());
          const set = waiting.get(s.node);
          notify.registerCleanupFunc(() => set.delete(notify));
          set.add(notify);
        }
        return ops.poll(s, timeout, notify);
      } });
    }
    stream.stream_ops = polls.get(ops);
    return stream;
  };
  return (fd) => {
    for (const s of sockets) if (!s.stream || m.FS.getStream(s.stream.fd) !== s.stream) sockets.delete(s); // Closed ones
    const stream = m.FS.getStream(fd), set = stream?.node && waiting.get(stream.node);
    if (!set) return;
    const ready = [...set];
    set.clear();
    for (const notify of ready) notify(stream.stream_ops.poll(stream, 0));
  };
}

// Reports disk requests that wait for more than a second, to tell a slow page from a slow server (D-T9 in
// docs/spec/05-device-transport.md). QEMU's sockets are WebSockets, so this looks at the NBD headers passing by.
function watchDisks(disks) {
  if (!disks.length) return;
  const ids = new Map(disks.map((d) => [String(d.port), d.id])), SLOW_MS = 1000;
  const report = (id, since, answered) => post({ type: 'slowDisk', id, ms: Math.round(performance.now() - since), answered });
  const Plain = globalThis.WebSocket;
  globalThis.WebSocket = class extends Plain {
    #waiting = null; // Request cookie → { since, reported }

    constructor(url, protocols) {
      super(url, protocols);
      const id = ids.get(new URL(url).port);
      if (!id) return;
      this.#waiting = new Map();
      const timer = setInterval(() => {
        for (const w of this.#waiting.values()) {
          if (!w.reported && performance.now() - w.since > SLOW_MS) { w.reported = true; report(id, w.since, false); }
        }
      }, SLOW_MS);
      this.addEventListener('close', () => clearInterval(timer));
      this.addEventListener('message', ({ data }) => { // Our server sends each reply as a message of its own.
        if (!(data instanceof ArrayBuffer) || data.byteLength < 16) return;
        const view = new DataView(data);
        if (view.getUint32(0) !== 0x67446698) return;
        const cookie = view.getBigUint64(8), w = this.#waiting.get(cookie);
        this.#waiting.delete(cookie);
        if (w && performance.now() - w.since > SLOW_MS) report(id, w.since, true);
      });
    }

    send(data) {
      const bytes = ArrayBuffer.isView(data) ? data : data instanceof ArrayBuffer ? new Uint8Array(data) : null;
      if (this.#waiting && bytes?.byteLength >= 28) {
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        if (view.getUint32(0) === 0x25609513 && view.getUint16(6) !== 2 /* DISC has no reply */) {
          this.#waiting.set(view.getBigUint64(8), { since: performance.now(), reported: false });
        }
      }
      super.send(data);
    }
  };
}

// Emscripten keeps everything a socket receives until QEMU reads it. A fast sender could fill the page's memory, so drop
// network data above a limit, as a real network would. Our server puts only whole frames into each message (N7 in
// docs/spec/07-network.md), and QEMU sees no gap.
const NETWORK_KEPT = 2 ** 20;
let framesDropped = 0; // In messages
function boundNetwork(network, sockets) {
  if (!network) return;
  const Plain = globalThis.WebSocket;
  globalThis.WebSocket = class extends Plain {
    constructor(url, protocols) {
      super(url, protocols);
      if (new URL(url).port !== String(network.port)) return;
      this.addEventListener('message', (e) => { // Runs before Emscripten's handler, which is added later.
        let kept = 0;
        for (const s of sockets) if (s.dport === network.port) for (const { data } of s.recv_queue) kept += data.length;
        if (kept + e.data.byteLength > NETWORK_KEPT) { framesDropped++; e.stopImmediatePropagation(); }
      });
    }
  };
}

// The emulated serial port loses characters when more than 16 arrive at once, and boot loaders read slowly.
const TYPE_MS = 50;
let typing = Promise.resolve();
function typeText(text, wanted = () => true) {
  typing = typing.then(async () => {
    for (const c of text) {
      if (!wanted()) return;
      term.input(c);
      await new Promise((r) => setTimeout(r, TYPE_MS));
    }
  });
  return typing;
}

// Boot script: wait for a text, type the answer, go on with the next step. Ends when the user types.
let script = [], scriptFrom = 0, scriptBusy = false;
async function runScript() {
  if (scriptBusy || !script.length) return;
  const end = findOutput(script[0].expect, scriptFrom);
  if (end < 0) return;
  scriptFrom = end;
  scriptBusy = true;
  const { send } = script.shift(), steps = script;
  await typeText(send, () => script === steps);
  scriptBusy = false;
  runScript(); // The next text may be there already.
}
const stopScript = () => { script = []; };
// Not term.onData: the terminal's own answers to cursor queries arrive there too.
for (const event of ['keydown', 'beforeinput', 'paste']) document.getElementById('terminal').addEventListener(event, stopScript, true);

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

function heapMiB(memoryMiB) {
  if (Number.isInteger(memoryMiB) && memoryMiB >= 64 && memoryMiB <= 192) return 384;
  if ([256, 512, 1024].includes(memoryMiB)) return memoryMiB + 256;
  throw new RangeError('memoryMiB must be 64–192, 256, 512 or 1024');
}

async function start(config = {}) {
  if (started) throw new Error('already started');
  const c = { ...DEFAULTS, ...config, jit: { ...DEFAULTS.jit, ...config.jit } };
  let args, heap;
  try {
    heap = heapMiB(c.memoryMiB);
    args = qemuArgs(c);
    inRange('jit.threshold', c.jit.threshold, 1, 1e9);
    inRange('jit.maxInstances', c.jit.maxInstances, 2, 12000);
  } catch (e) {
    fail('bad_config', e);
    throw e;
  }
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
    if (heap > 384 && manifest.maxHeapMiB !== 1280) {
      throw new Error('Rebuild the engine to enable larger VM memory sizes.');
    }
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
    script = [...c.boot?.script ?? []];
    watchDisks(c.disks ?? []);
    const sockets = new Set();
    boundNetwork(c.network, sockets);
    let wake;
    const module = {
      INITIAL_MEMORY: heap * 2 ** 20,
      arguments: args,
      pty: slave,
      // Emscripten turns QEMU's TCP connections into WebSockets with these subprotocols (D-T3).
      websocket: c.token ? { subprotocol: `binary, bigos.${c.token}` } : {},
      preRun: [(m) => {
        m.TTY.stream_ops.poll = pollTerminal();
        if (c.token) wake = wakeSocketPolls(m, sockets);
        m.FS.mkdir('/firmware');
        for (const [name, data] of files) m.FS.writeFile(`/${name}`, data);
      }],
      onRuntimeInitialized() {
        module._bigos_jit_configure(c.jit.enabled ? 1 : 0, c.jit.threshold, c.jit.maxInstances);
        if (c.token) {
          for (const event of ['open', 'message', 'close']) module.websocket.on(event, wake);
          module.websocket.on('error', ([fd]) => wake(fd));
        }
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
  sendText: (text) => { stopScript(); term.input(text); },
  typeText: (text) => typeText(text),
  get networkDrops() { return framesDropped; },
  get output() { return output; },
  get outputEnd() { return outputStart + output.length; },
  findOutput, readOutput,
  onMessage: (f) => { listeners.add(f); return () => listeners.delete(f); },
};

post({ type: 'hello', protocol: 2, caps: caps() });

const q = new URLSearchParams(location.search);
if (q.has('autostart')) {
  const num = (k, d) => (q.has(k) ? Number(q.get(k)) : d);
  start({
    memoryMiB: num('memory', DEFAULTS.memoryMiB),
    tbCacheMiB: num('tb', DEFAULTS.tbCacheMiB),
    jit: { enabled: q.get('jit') !== '0', threshold: num('threshold', DEFAULTS.jit.threshold) },
  }).catch(() => {});
}
