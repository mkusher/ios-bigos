// JIT vs interpreter, per docs/spec/04-verification.md (M3 workloads). Writes results/<engine>-<date>.json.
//   npm run bench            RUNS=5 for the full protocol
import { mkdirSync, writeFileSync } from 'node:fs';
import { cpus, release } from 'node:os';
import { test } from '@playwright/test';
import { VM } from './vm.mjs';

const RUNS = Number(process.env.RUNS ?? 3);
const WORKLOADS = ['sha256', 'gzip', 'fork'];
const results = { host: cpus()[0].model, darwin: release(), runs: RUNS, seconds: { jit: {}, tci: {} }, stats: {} };
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

test.describe.configure({ timeout: 90 * 60_000 });

for (const mode of ['tci', 'jit']) {
  test(`measure ${mode}`, async ({ browser }) => {
    const boots = [];
    for (let i = 0; i <= RUNS; i++) {
      const page = await browser.newPage();
      const vm = new VM(page);
      const ms = await vm.boot({ jit: { enabled: mode === 'jit' } });
      if (i > 0) boots.push(ms / 1000);           // the first boot warms caches
      if (i === RUNS) {
        results.browser = `${browser.browserType().name()} ${browser.version()}`;
        for (const w of WORKLOADS) {
          await vm.bench(w);                      // discarded warm-up run
          const runs = [];
          for (let r = 0; r < RUNS; r++) runs.push(await vm.bench(w));
          results.seconds[mode][w] = runs;
          console.log(mode, w, runs.map((s) => s.toFixed(2)).join(' '));
        }
        results.stats[mode] = await vm.stats();
      }
      await page.close();
    }
    results.seconds[mode].boot = boots;
    console.log(mode, 'boot', boots.map((s) => s.toFixed(2)).join(' '));
  });
}

test.afterAll(() => {
  const { jit, tci } = results.seconds;
  if (!jit.boot || !tci.boot) return;
  mkdirSync('results', { recursive: true });
  const file = `results/${results.browser.replace(/\W+/g, '-')}-${new Date().toISOString().slice(0, 16).replace(':', '')}.json`;
  writeFileSync(file, JSON.stringify(results, null, 2) + '\n');
  console.table(Object.fromEntries(['boot', ...WORKLOADS].map((w) => [w, {
    'interpreter s': +median(tci[w]).toFixed(2), 'JIT s': +median(jit[w]).toFixed(2), speedup: +(median(tci[w]) / median(jit[w])).toFixed(2),
  }])));
  console.log(results.stats.jit, file);
});
