import { expect, test } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { VM } from './vm.mjs';

const digest = (data, algorithm = 'sha256') => createHash(algorithm).update(data).digest('hex');

for (const [memoryMiB, heap] of [[128, 384], [192, 384], [256, 512], [512, 768], [1024, 1280]]) {
  test(`RAM ${memoryMiB} MiB boots with ${heap} MiB heap`, async ({ page }) => {
    await page.addInitScript(() => {
      WebAssembly.Memory = class extends WebAssembly.Memory {
        constructor(options) {
          super(options);
          if (options.shared) window.heapMiB = this.buffer.byteLength / 2 ** 20;
        }
      };
    });
    const vm = new VM(page);
    const ms = await vm.boot({ memoryMiB });
    expect(await page.evaluate(() => window.heapMiB)).toBe(heap);
    const total = Number((await vm.run('cat /proc/meminfo')).match(/MemTotal:\s+(\d+)/)?.[1]) / 1024;
    console.log({ memoryMiB, heap, ms, usableMiB: total });
    expect(total).toBeGreaterThan(memoryMiB * 0.65);
    expect(total).toBeLessThanOrEqual(memoryMiB);
  });
}

test.beforeAll(() => {
  expect(readdirSync('web'), 'Build the web engine with npm run engine').toContain('engine');
  expect(readdirSync('web/engine'), 'Run npm run engine to finish the build').toContain('manifest.json');
});

test('engine bundle matches build inputs and manifest', async ({ request }) => {
  const manifest = JSON.parse(readFileSync('web/engine/manifest.json', 'utf8'));
  const pins = readFileSync('engine/pins.env', 'utf8').split('\n').filter(l => l && !l.startsWith('#'));
  expect(manifest.pins).toEqual(Object.fromEntries(pins.map(l => l.split(/=(.*)/, 2))));
  const patches = readdirSync('engine/patches').filter(n => n.endsWith('.patch'));
  expect(manifest.patches).toEqual(Object.fromEntries(patches.map(n =>
    [n, digest(readFileSync(`engine/patches/${n}`))])));
  expect(Object.keys(manifest.files)).toEqual(expect.arrayContaining([
    'kernel.img', 'rootfs.bin', 'qemu-system-x86_64.js', 'qemu-system-x86_64.wasm',
    expect.stringMatching(/^firmware\/.+/),
  ]));
  for (const [name, entry] of Object.entries(manifest.files)) {
    const bytes = readFileSync(`web/engine/${name}`);
    expect(bytes.length, name).toBeGreaterThan(0);
    expect(entry, name).toEqual({ bytes: bytes.length, sha256: digest(bytes) });
  }
  const wasm = await request.head('/engine/qemu-system-x86_64.wasm');
  expect(wasm.status()).toBe(200);
  expect(wasm.headers()['content-type']).toBe('application/wasm');
});

// Independent references for the data and signed 64-bit recurrence in guest/bin/selfcheck.
function verifyChecks(output) {
  const input = Array.from({ length: 60000 }, (_, i) => `${i + 1}\n`).join('');
  let h = 1n;
  for (let i = 0n; i < 5000n; i++) {
    h = BigInt.asIntN(64, (h * 6364136223846793005n + i) ^ (h >> 7n));
  }
  const checks = output.split('\n').map(line => line.trim());
  expect(checks).toEqual([
    `CHECK sha256 ${digest(input)}`, `CHECK sha512 ${digest(input, 'sha512')}`,
    `CHECK md5 ${digest(input, 'md5')}`, expect.stringMatching(/^CHECK gzip [a-f0-9]{32}$/),
    `CHECK gunzip ${digest(input, 'md5')}`, expect.stringMatching(/^CHECK sort [a-f0-9]{32}$/),
    expect.stringMatching(/^CHECK float -?\d+\.\d{12}$/), `CHECK int64 ${h}`, 'CHECK done',
  ]);
}

// Keep both runs in one test so retries and filtering cannot silently skip the comparison.
test('Linux boots and produces correct, identical results with JIT on and off', async ({ browser }) => {
  test.setTimeout(30 * 60_000);
  const outputs = [];
  for (const enabled of [true, false]) {
    await test.step(`JIT ${enabled ? 'on' : 'off'}`, async () => {
      const page = await browser.newPage();
      try {
        const vm = new VM(page);
        const bootMs = await vm.boot({ jit: { enabled } });
        await expect(page.locator('#brand')).toHaveCount(0);
        expect(await vm.run('uname -srm')).toBe('Linux 6.1.0 x86_64');
        const output = await vm.run('selfcheck', 600_000);
        const stats = await vm.stats();
        console.log({ enabled, bootMs, stats });
        verifyChecks(output);
        outputs.push(output);
        expect(stats.compileFailures).toBe(0);
        expect(stats.tbExecTci).toBeGreaterThan(0);
        expect(stats.liveInstances).toBeLessThanOrEqual(12000);
        if (enabled) {
          expect(stats.modulesCompiled).toBeGreaterThan(0);
          expect(stats.tbExecWasm).toBeGreaterThan(0);
          expect(stats.moduleBytes).toBeGreaterThan(0);
        } else {
          expect(stats).toMatchObject({ modulesCompiled: 0, tbExecWasm: 0, moduleBytes: 0, liveInstances: 0 });
        }
        if (process.platform === 'darwin') {
          const memory = vm.memory();
          console.log('content process MiB', memory);
          expect(memory.now).toBeLessThan(1300);
          expect(memory.peak).toBeLessThan(1700);
        }
      } finally {
        await page.close();
      }
    });
  }
  expect(outputs[0]).toBe(outputs[1]);
});
