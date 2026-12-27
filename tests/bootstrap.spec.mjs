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

test('phone layout opens idle with branding, terminal and protocol 1', async ({ page }) => {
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
  expect(state.messages).toEqual([{ type: 'hello', protocol: 1, caps: state.caps }]);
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

test('invalid configuration is rejected before loading or consuming the start attempt', async ({ page }) => {
  await page.goto('/');
  for (const config of [{ memoryMiB: 63 }, { memoryMiB: 193 }, { tbCacheMiB: 15 }, { tbCacheMiB: 65 },
    { jit: { threshold: 0 } }, { jit: { threshold: 1.5 } }, { jit: { maxInstances: 1 } },
    { jit: { maxInstances: 12001 } }]) {
    await expect(page.evaluate(c => bigos.start(c), config)).rejects.toThrow(/must be/);
  }
  await expect(page.locator('#status')).toHaveText('idle');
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
