// Can the unmodified engine use a disk (NBD) and a network card (Ethernet frames) served over loopback WebSockets?
//   node spikes/s2-socket-devices/run.mjs net              ping a fake gateway from the bundled guest
//   node spikes/s2-socket-devices/run.mjs disk FILE.iso    boot a stock Alpine "virt" ISO, streamed over NBD
// Options: --engine=DIR (another engine build), --memory=192, --instances=12000, --threshold=1500, --follow, --debug, --sample, --nudge-page, --port=8091 (uses three in a row),
//   --stall=MS or --fail (delay the reply to read 6000, or answer it with an I/O error), --kernel-only (stop once kernel and initramfs are loaded),
//   --heap=384 (or 768: wasm heap in MiB),
//   --no-wake (leave out the poll fix, to see what it changes)
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { closeSync, fstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { createRequire } from 'node:module';
import { webkit } from '@playwright/test';

const { wsServer: WebSocketServer } = createRequire(createRequire(import.meta.url).resolve('@playwright/test'))('playwright-core/lib/utilsBundle');
const [mode, iso] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
assert.ok(mode === 'net' || (mode === 'disk' && iso), 'usage: run.mjs net | disk FILE.iso');
const flag = (name) => process.argv.find((a) => a.startsWith(`--${name}`));
const memory = Number(flag('memory=')?.split('=')[1] ?? (mode === 'disk' ? 192 : 128));
const engine = flag('engine=')?.split('=')[1] ?? 'web/engine';
const heap = Number(flag('heap=')?.split('=')[1] ?? 384);
const WEB = Number(flag('port=')?.split('=')[1] ?? 8091), DISK = WEB + 1, NET = WEB + 2;
const stats = { diskConnections: 0, diskBad: 0, slowestSendMs: 0, diskReads: 0, diskBytes: 0, framesIn: 0, framesOut: 0 };

// --- NBD server: fixed newstyle handshake, one read-only export, simple replies.
let lastRead;
function serveDisk(ws) {
  stats.diskConnections++;
  const fd = openSync(iso, 'r'), size = fstatSync(fd).size;
  let input = Buffer.alloc(0), phase = 'flags';
  const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };
  const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
  const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; };
  const transmissionFlags = 1 | 2; // HAS_FLAGS, READ_ONLY
  const optionReply = (option, type, data = Buffer.alloc(0)) =>
    ws.send(Buffer.concat([u64(0x3e889045565a9n), u32(option), u32(type), u32(data.length), data]));
  const take = (n) => { const b = input.subarray(0, n); input = input.subarray(n); return b; };
  ws.send(Buffer.concat([Buffer.from('NBDMAGICIHAVEOPT'), u16(1 | 2)]));
  ws.on('close', () => closeSync(fd));
  ws.on('message', (data) => {
    input = Buffer.concat([input, data]);
    for (;;) {
      if (phase === 'flags') {
        if (input.length < 4) return;
        take(4); phase = 'options';
      } else if (phase === 'options') {
        if (input.length < 16 || input.length < 16 + input.readUInt32BE(12)) return;
        const option = input.readUInt32BE(8), length = input.readUInt32BE(12);
        take(16 + length);
        if (option === 6 || option === 7) { // INFO, GO
          optionReply(option, 3, Buffer.concat([u16(0), u64(size), u16(transmissionFlags)]));
          optionReply(option, 1);
          if (option === 7) phase = 'transmission';
        } else if (option === 2) return ws.close(); // ABORT
        else optionReply(option, 0x80000001); // unsupported
      } else {
        if (input.length < 28) return;
        const request = take(28), type = request.readUInt16BE(6);
        if (type === 2) return ws.close();
        const offset = Number(request.readBigUInt64BE(16)), length = request.readUInt32BE(24);
        const ok = type === 0 && offset + length <= size;
        if (!ok) { stats.diskBad++; console.log('BAD REQUEST', { type, offset, length, size }); }
        lastRead = { at: Date.now(), offset, length };
        const body = Buffer.alloc(ok ? length : 0);
        if (ok) { readSync(fd, body, 0, length, offset); stats.diskReads++; stats.diskBytes += length; }
        const inject = stats.diskReads === 6000, fail = inject && flag('fail');
        const reply = Buffer.concat([u32(0x67446698), u32(fail ? 5 : ok ? 0 : 22), request.subarray(8, 16), fail ? Buffer.alloc(0) : body]);
        const stall = inject && Number(flag('stall=')?.split('=')[1] ?? 0);
        if (stall || fail) console.log('INJECT', { stall, fail: Boolean(fail), offset });
        if (stall) setTimeout(() => ws.send(reply), stall); else ws.send(reply);
      }
    }
  });
}

// --- Gateway 10.0.2.2: answers ARP and ping. QEMU puts a 32-bit length before each frame.
function serveNet(ws) {
  const mac = Buffer.from('525500000202', 'hex'), ip = Buffer.from([10, 0, 2, 2]);
  let input = Buffer.alloc(0);
  const send = (frame) => {
    const head = Buffer.alloc(4); head.writeUInt32BE(frame.length);
    stats.framesOut++; ws.send(Buffer.concat([head, frame]));
  };
  const checksum = (b) => {
    let sum = 0;
    for (let i = 0; i < b.length; i += 2) sum += (b[i] << 8) | (b[i + 1] ?? 0);
    while (sum >> 16) sum = (sum & 0xffff) + (sum >> 16);
    return ~sum & 0xffff;
  };
  ws.on('message', (data) => {
    input = Buffer.concat([input, data]);
    while (input.length >= 4 && input.length >= 4 + input.readUInt32BE(0)) {
      const frame = Buffer.from(input.subarray(4, 4 + input.readUInt32BE(0)));
      input = input.subarray(4 + frame.length);
      stats.framesIn++;
      const sender = Buffer.from(frame.subarray(6, 12)), type = frame.readUInt16BE(12);
      if (type === 0x0806 && frame.subarray(38, 42).equals(ip)) {
        const from = Buffer.from(frame.subarray(22, 32));
        sender.copy(frame, 0); mac.copy(frame, 6); frame.writeUInt16BE(2, 20);
        mac.copy(frame, 22); ip.copy(frame, 28); from.copy(frame, 32);
        send(frame);
      } else if (type === 0x0800 && frame[23] === 1 && frame[34] === 8 && frame.subarray(30, 34).equals(ip)) {
        const from = Buffer.from(frame.subarray(26, 30)), end = 14 + frame.readUInt16BE(16);
        sender.copy(frame, 0); mac.copy(frame, 6); ip.copy(frame, 26); from.copy(frame, 30);
        frame[34] = 0; frame.writeUInt16BE(0, 36); frame.writeUInt16BE(checksum(frame.subarray(34, end)), 36);
        send(frame);
      }
    }
  });
}
const servers = [[DISK, serveDisk], [NET, serveNet]].map(([port, serve]) => {
  const server = new WebSocketServer({ host: '127.0.0.1', port, handleProtocols: () => 'binary' });
  server.on('connection', (ws) => { if (flag('debug')) console.log('connection', port); serve(ws); });
  return server;
});

// --- Page: the real controller with other QEMU arguments and, unless --no-wake, a poll that wakes QEMU.
let controller = readFileSync('web/controller.js', 'utf8');
const replace = (from, to) => { assert.ok(controller.includes(from), `controller.js changed: ${from}`); controller = controller.replace(from, to); };
replace("'-nic', 'none',", `'-netdev', 'stream,id=n0,server=off,addr.type=inet,addr.host=127.0.0.1,addr.port=${NET}',
    '-device', 'virtio-net-pci,netdev=n0,romfile=',`);
if (mode === 'disk') {
  replace("'-kernel', '/kernel.img',", '');
  replace("'if=virtio,format=raw,file=/rootfs.bin'", `'media=cdrom,readonly=on,format=raw,file=nbd://127.0.0.1:${DISK}/iso'`);
  replace("'-append', 'console=ttyS0 root=/dev/vda rw loglevel=7 panic=-1',", "'-boot', 'd',");
}
if (!flag('no-wake')) {
  replace("m.FS.mkdir('/firmware');", `m.FS.mkdir('/firmware');
        const create = m.FS.createStream;
        m.FS.createStream = (...a) => {
          const s = create(...a), poll = s.node?.sock && s.stream_ops.poll;
          if (poll && !poll.wakes) {
            s.stream_ops.poll = (stream, timeout, notify) => {
              const mask = poll(stream);
              if (notify) {
                const set = stream.node.waiting ??= new Set();
                notify.registerCleanupFunc?.(() => set.delete(notify));
                set.add(notify);
              }
              return mask;
            };
            s.stream_ops.poll.wakes = true;
          }
          return s;
        };`);
  replace('engine = module;', `engine = module;
        const wake = (fd) => {
          const set = module.FS.getStream(fd)?.node.waiting;
          if (set) for (const notify of [...set]) { set.delete(notify); notify(1 | 4); }
        };
        for (const e of ['open', 'message', 'close']) module.websocket.on(e, wake);
        module.websocket.on('error', ([fd]) => wake(fd));`);
}
replace('pty: slave,', 'pty: slave, websocket: {},');
if (flag('debug')) {
  replace("engine = module;", `engine = module;
        for (const n of ['WebSocket']) { const W = globalThis[n]; globalThis[n] = class extends W { constructor(u, p) { console.log('ws', u, p); super(u, p);
          this.addEventListener('open', () => console.log('open')); this.addEventListener('close', (e) => console.log('close', e.code)); this.addEventListener('message', (e) => console.log('rx', e.data.byteLength)); }
          send(d) { console.log('tx', d.byteLength ?? d.length); super.send(d); } }; }`);
}

const web = spawn('node', ['tests/server.mjs'], { env: { ...process.env, PORT: WEB }, stdio: ['ignore', 'pipe', 'inherit'] });
const browser = await webkit.launch();
let followTimer, sampleTimer;
try {
  await new Promise((resolve) => web.stdout.once('data', resolve));
  const page = await browser.newPage();
  const logs = [];
  page.on('console', (m) => logs.push(m.text()));
  page.on('pageerror', (e) => logs.push(e.message));
  await page.route('**/controller.js', (r) => r.fulfill({ contentType: 'text/javascript', body: controller }));
  // Engines built before P6 (docs/spec/01-engine.md) have a getaddrinfo that QEMU cannot use. Fix it in the page's copy.
  let glue = readFileSync(`${engine}/qemu-system-x86_64.js`, 'utf8')
    .replace('if(flags&32){return-2}', '').replace('=BigInt(canon)', '=0n');
  const wasm = readFileSync(`${engine}/qemu-system-x86_64.wasm`);
  if (heap !== 384) {
    // The binary declares a fixed 384 MiB memory: 6144 pages, as minimum and maximum. 768 MiB has the same length.
    assert.equal(heap, 768);
    glue = glue.replace('402653184', String(heap * 2 ** 20));
    const at = wasm.indexOf(Buffer.from([2, 3, 0x80, 0x30, 0x80, 0x30])); // memory import, shared with maximum
    assert.ok(at > 0 && at < 10_000, 'memory import not found');
    wasm[at + 3] = wasm[at + 5] = 0x60;
  }
  await page.route('**/qemu-system-x86_64.wasm', (r) => r.fulfill({ contentType: 'application/wasm',
    headers: { 'Cross-Origin-Resource-Policy': 'same-origin' }, body: wasm }));
  await page.route('**/qemu-system-x86_64.js', (r) => r.fulfill({ contentType: 'text/javascript',
    headers: { 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'same-origin' }, body: glue }));
  await page.goto(`http://127.0.0.1:${WEB}/`);
  const began = Date.now();
  const jit = { maxInstances: Number(flag('instances=')?.split('=')[1] ?? 12000), threshold: Number(flag('threshold=')?.split('=')[1] ?? 1500) };
  await page.evaluate((c) => window.bigos.start(c), { memoryMiB: memory, jit });
  // Same trick as engine patch P4, on the page's own thread, which carries all socket traffic.
  if (flag('nudge-page')) await page.evaluate(() => { setInterval(() => { new ArrayBuffer(768 * 2 ** 20); }, 100); });
  const output = () => page.evaluate(() => window.bigos.output).catch(() => '(page gone)');
  let shown = 0;
  followTimer = flag('follow') && setInterval(async () => {
    const text = (await output()).slice(shown); shown += text.length;
    if (text) process.stdout.write(text);
    if (Date.now() % 10_000 < 1000) console.log(`\n[${Math.round((Date.now() - began) / 1000)} s]`, JSON.stringify(stats), logs.slice(-2));
  }, 1000);
  if (flag('sample')) {
    sampleTimer = setInterval(() => {
      const pid = execFileSync('pgrep', ['-f', 'ms-playwright.*WebContent'], { encoding: 'utf8' }).trim().split('\n').at(-1);
      const out = execFileSync('footprint', ['-f', 'bytes', pid], { encoding: 'utf8' });
      console.log('SAMPLE', Math.round((Date.now() - began) / 1000), Math.round(Number(/phys_footprint: (\d+)/.exec(out)[1]) / 2 ** 20));
    }, 5000);
  }
  const waitFor = async (text, from, seconds) => {
    const deadline = Date.now() + seconds * 1000;
    while (Date.now() < deadline) {
      const i = (await output()).indexOf(text, from);
      if (i >= 0) return i + text.length;
      if (logs.some((l) => l.includes('Aborted('))) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`no ${JSON.stringify(text)}\n${(await output()).slice(-2500)}\n--- console\n${logs.slice(-15).join('\n')}\n${JSON.stringify(stats)}`);
  };
  const run = async (command, prompt, seconds = 120) => {
    const from = (await output()).length;
    await page.evaluate((c) => window.bigos.sendText(c), `${command}\r`);
    const end = await waitFor(`\n${prompt}`, from, seconds);
    console.log((await output()).slice(from, end).replace(/\r/g, ''));
  };
  if (mode === 'net') {
    await waitFor('bigos# ', 0, 180);
    if (flag('debug')) {
      const from = (await output()).length;
      await page.evaluate(() => window.bigos.sendText('\x01c'));
      await waitFor('(qemu) ', from, 10);
      await run('info network', '(qemu) ', 10).catch(() => {});
      console.log((await output()).slice(from));
      await page.evaluate(() => window.bigos.sendText('\x01c'));
    }
    await run('ifconfig eth0 10.0.2.15 up; ping -c 10 10.0.2.2', 'bigos# ');
    await run('grep 9p /proc/filesystems; mount -t 9p -o trans=tcp 10.0.2.2 /mnt 2>&1 | head -2', 'bigos# ', 60).catch((e) => console.log(e.message.split('\n')[0]));
  } else {
    // The ISO's boot menu is on the serial port, but its kernel is not told to use it.
    await waitFor('boot:', 0, 120);
    console.log(`boot prompt after ${((Date.now() - began) / 1000).toFixed(1)} s`, stats);
    for (const c of 'virt console=ttyS0,115200\r') { // more than 16 bytes at once overrun the emulated UART
      await page.evaluate((c) => window.bigos.sendText(c), c);
      await new Promise((r) => setTimeout(r, 50));
    }
    if (flag('kernel-only')) {
      const typed = Date.now();
      while (stats.diskReads < 11_500) {
        await new Promise((r) => setTimeout(r, 250));
        const text = await output(), idle = Date.now() - (lastRead?.at ?? typed);
        if (text.includes('EDD') || idle > 60_000) {
          console.log('HANG', { afterMs: Date.now() - typed, idleMs: idle, lastRead, stats });
          console.log(JSON.stringify(text.slice(-400)), logs);
          process.exitCode = 2;
          break;
        }
      }
      if (!process.exitCode) console.log(`LOADED after ${((Date.now() - typed) / 1000).toFixed(1)} s`);
      await browser.close(); web.kill();
      process.exit();
    }
    await waitFor('login: ', 0, 420);
    console.log(`login prompt after ${((Date.now() - began) / 1000).toFixed(1)} s`, stats);
    const prompt = 'localhost:~# ';
    await run('root', prompt);
    await run('uname -a; cat /etc/alpine-release; free -m; ip link', prompt);
    await run('modprobe -a virtio_net 9p 9pnet_fd 9pnet_virtio; echo modprobe=$?; grep 9p /proc/filesystems', prompt);
    if (flag('debug')) {
      const from = (await output()).length;
      await page.evaluate(() => window.bigos.sendText('\x01c'));
      await waitFor('(qemu) ', from, 10);
      await run('info network', '(qemu) ', 10).catch(() => {});
      console.log((await output()).slice(from));
      await page.evaluate(() => window.bigos.sendText('\x01c'));
    }
    await run('ifconfig eth0 10.0.2.15 up; ping -c 5 10.0.2.2', prompt);
    await run('dd if=/dev/sr0 of=/dev/null bs=1M count=32 skip=8', prompt, 300);
  }
  console.log(stats, await page.evaluate(() => window.bigos.stats()));
  if (flag('debug')) console.log(logs.join('\n'));
  if (process.platform === 'darwin') {
    const pid = execFileSync('pgrep', ['-f', 'ms-playwright.*WebContent'], { encoding: 'utf8' }).trim().split('\n').at(-1);
    console.log(execFileSync('footprint', [pid], { encoding: 'utf8' }).split('\n')
      .filter((l) => /phys_footprint|^\s*\d+ (MB|GB)/.test(l)).join('\n'));
  }
} finally {
  clearInterval(followTimer);
  clearInterval(sampleTimer);
  await browser.close();
  web.kill();
  for (const s of servers) { for (const c of s.clients) c.terminate(); s.close(); }
}
process.exit();
