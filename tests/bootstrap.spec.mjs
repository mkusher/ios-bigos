import { expect, test } from '@playwright/test';

// Capture the initial hello before the controller installs its public API.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    window.messages = [];
    window.webkit = { messageHandlers: { vm: { postMessage: m => window.messages.push(m) } } };
  });
  // Never depend on a locally built engine, even when one happens to be present.
  await page.route('**/engine/**', route => route.fulfill({ status: 404, body: 'missing' }));
});

test('loopback serves isolated pages, scripts, icons and errors', async ({ request }) => {
  for (const [url, type] of [['/', 'text/html'], ['/controller.js', 'text/javascript'],
    ['/bigos-shell.png', 'image/png'], ['/missing', null]]) {
    const r = await request.get(url);
    expect(r.status()).toBe(type ? 200 : 404);
    expect(r.headers()).toMatchObject({
      'cross-origin-opener-policy': 'same-origin',
      'cross-origin-embedder-policy': 'require-corp',
      'cross-origin-resource-policy': 'same-origin',
      'x-content-type-options': 'nosniff',
    });
    if (type) expect(r.headers()['content-type']).toBe(type);
  }
  const head = await request.head('/');
  expect(Number(head.headers()['content-length'])).toBeGreaterThan(0);
  expect(await head.body()).toHaveLength(0);
  expect((await request.post('/')).ok()).toBe(false);
});

test('phone layout opens idle with branding, terminal and protocol 2', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 667 });
  const engineRequests = [];
  page.on('request', r => { if (r.url().includes('/engine/')) engineRequests.push(r.url()); });
  await page.goto('/');
  await expect(page).toHaveTitle('Bigos Shell');
  await expect(page.locator('#brand')).toBeVisible();
  await expect(page.locator('#brand img')).toHaveJSProperty('naturalWidth', 180);
  await expect(page.locator('#terminal .xterm')).toBeVisible();
  await expect(page.locator('#status')).toHaveText('idle');
  const state = await page.evaluate(() => ({
    messages: window.messages, caps: bigos.caps(), stats: bigos.stats(), output: bigos.output,
  }));
  expect(state.caps).toMatchObject({ webAssembly: true, sharedArrayBuffer: true, crossOriginIsolated: true });
  expect(state.messages).toEqual([{ type: 'hello', protocol: 2, caps: state.caps }]);
  expect(state.stats).toBeNull();
  expect(state.output).toBe('');
  expect(engineRequests).toEqual([]);
});

test('a worker can mutate the page’s shared wasm memory', async ({ page }) => {
  await page.goto('/');
  expect(await page.evaluate(async () => {
    const memory = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });
    const url = URL.createObjectURL(new Blob([
      'onmessage = e => { Atomics.store(new Int32Array(e.data.buffer), 0, 42); postMessage("done") }',
    ], { type: 'text/javascript' }));
    const worker = new Worker(url);
    try {
      await new Promise((resolve, reject) => {
        worker.onmessage = resolve;
        worker.onerror = e => reject(new Error(e.message));
        worker.postMessage(memory);
      });
      return Atomics.load(new Int32Array(memory.buffer), 0);
    } finally {
      worker.terminate();
      URL.revokeObjectURL(url);
    }
  })).toBe(42);
});

const token = 'ab'.repeat(32);
const disk = { id: 'main', port: 50001, readOnly: false, kind: 'disk' };
const network = { port: 50003, mac: '52:54:00:12:34:56' };
const boot = { order: ['disk'], script: [] };
const badDevices = [
  { disks: [disk], boot }, { token: 'ab', disks: [disk], boot }, { token: token.toUpperCase(), control: { port: 50004 } }, { control: { port: 50004 } },
  ...[{ id: 'a,b' }, { id: '' }, { id: 'a\n' }, { id: 'A' }, { id: 'x'.repeat(32) }, { port: 80 }, { port: '50001' }, { port: 65536 }, { kind: 'floppy' },
    { readOnly: 'no' }].map(bad => ({ token, boot, disks: [{ ...disk, ...bad }] })),
  { token, disks: [disk, disk], boot }, { token, disks: Array(9).fill(disk), boot }, { token, disks: 'main', boot },
  { token, network: { ...network, mac: '52:54:00:12:34:56,x=y' } }, { token, network: { ...network, port: 1023 } },
  { boot }, { token, disks: [disk], boot: { order: ['cdrom'] } }, { token, disks: [disk], boot: { order: ['disk', 'disk'] } }, { boot: {} },
  { boot: { kernel: '/etc/passwd' } }, { boot: { kernel: 'bundled', shares: ['a b'] } }, { boot: { kernel: 'bundled', shares: ['a', 'a'] } },
  { token, disks: [disk], boot: { order: ['disk'], script: [{ expect: '', send: 'x' }] } },
];

test('invalid configuration is rejected before loading or consuming the start attempt', async ({ page }) => {
  await page.goto('/');
  for (const config of [{ memoryMiB: 63 }, { memoryMiB: 193 }, { tbCacheMiB: 15 }, { tbCacheMiB: 65 },
    { jit: { threshold: 0 } }, { jit: { threshold: 1.5 } }, { jit: { maxInstances: 1 } },
    { jit: { maxInstances: 12001 } }, ...badDevices]) {
    await expect(page.evaluate(c => bigos.start(c), config), JSON.stringify(config)).rejects.toThrow(/must (be|match|name)/);
    expect(await page.evaluate(() => window.messages.at(-1))).toMatchObject({ type: 'error', code: 'bad_config' });
  }
  await expect(page.evaluate(() => bigos.start())).rejects.toThrow(/manifest.json: HTTP 404/);
  expect(await page.evaluate(() => window.messages.at(-1))).toMatchObject({ type: 'error', code: 'load_failed' });
});

test('missing shared memory produces an unsupported error before fetch', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, 'SharedArrayBuffer', { value: undefined }));
  await page.goto('/');
  await expect(page.evaluate(() => bigos.start())).rejects.toThrow(/unsupported/);
  expect(await page.evaluate(() => window.messages.at(-1))).toMatchObject({ type: 'error', code: 'unsupported' });
});

// Replace only the generated engine module. The real controller, terminal and PTY still run.
async function stubEngine(page, source) {
  await page.route('**/engine/manifest.json', r => r.fulfill({ json: { files: { 'kernel.img': { bytes: 3 } } } }));
  await page.route('**/engine/kernel.img', r => r.fulfill({ body: 'abc' }));
  await page.route('**/engine/qemu-system-x86_64.js', r => r.fulfill({
    contentType: 'text/javascript', body: `export default async function (m) { ${source} }`,
  }));
}

test('autostart config, progress, serial readiness and counters reach the host', async ({ page }) => {
  await stubEngine(page, `
    window.args = m.arguments;
    m._bigos_jit_configure = (...values) => { window.jit = values; };
    m._bigos_jit_stat = i => [10, 0, 0, 0, 2500000, 1, 2, 3, 4][i];
    m.onRuntimeInitialized();
    window.serial = text => m.pty.write([...new TextEncoder().encode(text)]);
  `);
  await page.goto('/?autostart&memory=64&tb=16&jit=0&threshold=42');
  await page.waitForFunction(() => window.serial !== undefined);
  await expect(page.locator('#brand')).toBeVisible();
  await expect(page.evaluate(() => bigos.start())).rejects.toThrow(/already started/);
  expect(await page.evaluate(() => window.jit)).toEqual([0, 42, 12000]);
  expect(await page.evaluate(() => window.args)).toEqual(expect.arrayContaining(['64M', 'tcg,tb-size=16']));
  await page.evaluate(() => { window.serial('first'); window.serial(' second'); });
  await page.waitForFunction(() => bigos.output.includes('first second'));
  await expect(page.locator('#brand')).toHaveCount(0);
  await page.waitForFunction(() => window.messages.some(m => m.type === 'stats'));
  const messages = await page.evaluate(() => window.messages);
  expect(messages.filter(m => !['hello', 'stats'].includes(m.type))).toEqual([
    { type: 'progress', loadedBytes: 3, totalBytes: 3 },
    { type: 'state', state: 'booting' }, { type: 'state', state: 'running' },
  ]);
  expect(messages.find(m => m.type === 'stats').stats).toMatchObject({
    tbExecTci: 10, compileMs: 3, compileFailures: 1, instancesEvicted: 2, instancesCollected: 3, liveInstances: 4,
  });
});

test('async engine failure reports the cause without declaring the guest running', async ({ page }) => {
  await stubEngine(page, 'throw new Error("test abort");');
  await page.goto('/');
  await page.evaluate(() => bigos.start());
  await expect(page.locator('#status')).toHaveText('engine_abort: test abort');
  expect(await page.evaluate(() => window.messages.at(-1))).toEqual({
    type: 'error', code: 'engine_abort', detail: 'test abort',
  });
  expect(await page.evaluate(() => window.messages.some(m => m.state === 'running'))).toBe(false);
});

const FAKE = `
  window.args = m.arguments; window.websocketOptions = m.websocket;
  m.websocket = { ...m.websocket, on() {} };
  m._bigos_jit_configure = () => {}; m._bigos_jit_stat = () => 0;
  m.onRuntimeInitialized();
  window.serial = text => m.pty.write([...new TextEncoder().encode(text)]);
  window.typed = []; m.pty.onReadable(() => window.typed.push(...m.pty.read()));
  m.pty.ioctl('TCSETS', { ...m.pty.ioctl('TCGETS'), lflag: 0, iflag: 0 });
`;
const typed = page => page.evaluate(() => String.fromCharCode(...window.typed));

test('devices become QEMU arguments, and the token only a subprotocol', async ({ page }) => {
  await stubEngine(page, FAKE);
  await page.goto('/');
  await page.evaluate(c => bigos.start(c), {
    token, network, control: { port: 50004 }, boot: { order: ['cdrom', 'disk'], script: [] },
    disks: [disk, { id: 'iso', port: 50002, readOnly: true, kind: 'cdrom' }],
  });
  await page.waitForFunction(() => window.serial);
  const args = await page.evaluate(() => window.args);
  const nbd = 'driver=nbd,node-name=disk-', at = 'server.type=inet,server.host=127.0.0.1,server.port=';
  for (const pair of [
    ['-blockdev', `${nbd}main,${at}50001,export=main,reconnect-delay=30,read-only=off`], ['-device', 'virtio-blk-pci,drive=disk-main,bootindex=2'],
    ['-blockdev', `${nbd}iso,${at}50002,export=iso,reconnect-delay=30,read-only=on`], ['-device', 'ide-cd,drive=disk-iso,bootindex=1'],
    ['-netdev', 'stream,id=net0,server=off,addr.type=inet,addr.host=127.0.0.1,addr.port=50003,reconnect-ms=1000'],
    ['-device', 'virtio-net-pci,netdev=net0,mac=52:54:00:12:34:56,romfile='],
    ['-chardev', 'socket,id=control,server=off,host=127.0.0.1,port=50004,reconnect-ms=1000'], ['-mon', 'chardev=control,mode=control'],
  ]) expect(args.some((a, i) => a === pair[0] && args[i + 1] === pair[1]), pair.join(' ')).toBe(true);
  for (const absent of ['-kernel', '-append', '-nic']) expect(args).not.toContain(absent);
  expect(args.join(' ')).not.toContain(token);
  expect(await page.evaluate(() => window.websocketOptions)).toEqual({ subprotocol: `binary, bigos.${token}` });
});

test('shares are passed to the bundled guest', async ({ page }) => {
  await stubEngine(page, FAKE);
  await page.goto('/');
  await page.evaluate(() => bigos.start({ boot: { kernel: 'bundled', shares: ['shared', 'work'] } }));
  await page.waitForFunction(() => window.serial);
  expect(await page.evaluate(() => window.args.find(a => a.startsWith('console=')))).toMatch(/ bigos\.shares=shared,work$/);
});

test('a boot script answers slowly, in order, until the user types', async ({ page }) => {
  await stubEngine(page, FAKE);
  await page.goto('/');
  const start = c => page.evaluate(c => bigos.start(c), { token, disks: [disk], boot: { order: ['disk'], script: c } });
  await start([{ expect: 'boot:', send: 'virt\r' }, { expect: 'login:', send: 'root\r' }, { expect: '# ', send: 'never' }]);
  await page.waitForFunction(() => window.serial);
  const from = Date.now();
  await page.evaluate(() => window.serial('login: boot'));
  await page.evaluate(() => window.serial(': '));
  await expect.poll(() => typed(page)).toBe('virt\r');
  expect(Date.now() - from).toBeGreaterThanOrEqual(200);
  await page.evaluate(() => window.serial('login:')); // The one before "boot:" does not count.
  await expect.poll(() => typed(page)).toBe('virt\rroot\r');
  await page.evaluate(() => { bigos.sendText('x'); window.serial('# '); });
  await page.waitForTimeout(300);
  expect(await typed(page)).toBe('virt\rroot\rx');
  await page.evaluate(() => bigos.typeText('abc'));
  expect(await typed(page)).toBe('virt\rroot\rxabc');
});

test('old serial output is dropped while positions stay valid', async ({ page }) => {
  await stubEngine(page, FAKE);
  await page.goto('/');
  await page.evaluate(() => bigos.start());
  await page.waitForFunction(() => window.serial);
  const r = await page.evaluate(async () => {
    const line = 'x'.repeat(4095) + '|';
    for (let i = 0; i < 700; i++) { window.serial(line); if (i % 20 === 0) await new Promise(r => setTimeout(r)); }
    window.serial('MARK tail');
    for (let i = 0; i < 500 && bigos.findOutput('MARK tail') < 0; i++) await new Promise(r => setTimeout(r, 10));
    const end = bigos.findOutput('MARK');
    return { end, total: bigos.outputEnd, kept: bigos.output.length, text: bigos.readOutput(end - 4, end), gone: bigos.readOutput(0, 10),
      late: bigos.findOutput('MARK', end) };
  });
  expect(r).toMatchObject({ end: 700 * 4096 + 4, total: 700 * 4096 + 9, text: 'MARK', gone: '', late: -1 });
  expect(r.kept).toBeGreaterThanOrEqual(2 ** 20);
  expect(r.kept).toBeLessThanOrEqual(2 ** 21);
});

test('running out of memory is reported once, as such', async ({ page }) => {
  await stubEngine(page, 'm.onAbort("OOM"); throw new Error("Aborted(OOM)");');
  await page.goto('/');
  await page.evaluate(() => bigos.start());
  await page.waitForTimeout(50);
  expect(await page.evaluate(() => window.messages.filter(m => m.type === 'error'))).toEqual([{ type: 'error', code: 'out_of_memory', detail: 'OOM' }]);
});

test('disk requests that wait too long are reported', async ({ page }) => {
  await page.addInitScript(() => {
    window.WebSocket = class extends EventTarget { constructor(url) { super(); window.sockets = [...window.sockets ?? [], this]; } send() {} };
  });
  await stubEngine(page, FAKE);
  await page.goto('/');
  await page.evaluate(c => bigos.start(c), { token, disks: [disk], boot });
  await page.waitForFunction(() => window.serial);
  await page.evaluate(async () => {
    const ws = new WebSocket('ws://127.0.0.1:50001/'), other = new WebSocket('ws://127.0.0.1:50003/');
    const request = cookie => { const v = new DataView(new ArrayBuffer(28)); v.setUint32(0, 0x25609513); v.setBigUint64(8, cookie); return new Uint8Array(v.buffer); };
    const answer = cookie => { const v = new DataView(new ArrayBuffer(16)); v.setUint32(0, 0x67446698); v.setBigUint64(8, cookie); ws.dispatchEvent(new MessageEvent('message', { data: v.buffer })); };
    ws.send(request(1n)); ws.send(request(2n)); other.send(request(3n));
    answer(1n);
    await new Promise(r => setTimeout(r, 2300));
    answer(2n);
  });
  const slow = await page.evaluate(() => window.messages.filter(m => m.type === 'slowDisk'));
  expect(slow).toEqual([{ type: 'slowDisk', id: 'main', ms: expect.any(Number), answered: false }, { type: 'slowDisk', id: 'main', ms: expect.any(Number), answered: true }]);
  expect(slow[1].ms).toBeGreaterThanOrEqual(2200);
});
