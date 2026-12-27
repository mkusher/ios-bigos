import { expect, test } from '@playwright/test';
import { VM } from './vm.mjs';

const selfcheck = {};

for (const enabled of [true, false]) {
  test(`boots Linux and passes the self-check, JIT ${enabled ? 'on' : 'off'}`, async ({ page }) => {
    const vm = new VM(page);
    const bootMs = await vm.boot({ jit: { enabled } });
    expect(await vm.run('uname -srm')).toBe('Linux 6.1.0 x86_64');
    selfcheck[enabled] = await vm.run('selfcheck', 600_000);
    expect(selfcheck[enabled]).toContain('CHECK done');

    const stats = await vm.stats();
    console.log(`JIT ${enabled ? 'on' : 'off'}: prompt after ${(bootMs / 1000).toFixed(1)} s`, stats);
    const memory = vm.memory();
    console.log('content process MiB', memory);
    expect(memory.now).toBeLessThan(1300);    // catches leaks
    expect(memory.peak).toBeLessThan(1700);   // short spike while WebKit compiles QEMU
    if (enabled) expect(stats.modulesCompiled).toBeGreaterThan(0);
    else expect(stats.modulesCompiled).toBe(0);
    expect(stats.compileFailures).toBe(0);
  });
}

test('JIT and interpreter compute the same results', () => {
  test.skip(!selfcheck.true || !selfcheck.false, 'needs both boots');
  expect(selfcheck.true).toBe(selfcheck.false);
});
