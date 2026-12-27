// The JIT must keep working after it reaches its instance cap (spec patch P5). A low cap forces many evictions.
import { expect, test } from '@playwright/test';
import { VM } from './vm.mjs';

test('stays fast and keeps compiling across evictions', async ({ page }) => {
  const vm = new VM(page);
  await vm.boot({ jit: { maxInstances: 4000 } });
  const seconds = [];
  for (let i = 0; i < 5; i++) seconds.push(await vm.bench('fork', 1));
  const s = await vm.stats();
  console.log('fork seconds', seconds.map((x) => x.toFixed(1)).join(' '), s);
  expect(s.instancesEvicted).toBeGreaterThanOrEqual(5 * 2000);
  expect(s.instancesCollected).toBeGreaterThan(0);
  expect(s.liveInstances).toBeLessThanOrEqual(4000);
  // Before P5, the default cap already led to millions of modules here.
  expect(s.modulesCompiled).toBeLessThan(200_000);
  expect(seconds.at(-1)).toBeLessThan(seconds[0] * 2);
});
