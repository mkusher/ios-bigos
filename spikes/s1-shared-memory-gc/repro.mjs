// Shows how shared wasm memory delays garbage collection in WebKit workers. macOS only (uses `footprint`).
//   node spikes/s1-shared-memory-gc/repro.mjs
import { execSync } from 'node:child_process';
import { webkit } from '@playwright/test';

const workerSource = `onmessage = ({ data: { mib, nudgeMiB, ms } }) => {
  if (mib) {
    const memory = new WebAssembly.Memory({ initial: mib * 16, maximum: mib * 16, shared: true });
    globalThis.keep = [memory, new Uint8Array(memory.buffer)];
  }
  const start = performance.now();
  let last = start, n = 0;
  while (performance.now() - start < ms) {            // never returns to the event loop, like a vCPU thread
    for (let i = 0; i < 2000; i++) globalThis.x = { n: n++ };
    if (nudgeMiB && performance.now() - last > 20) { new ArrayBuffer(nudgeMiB * 2 ** 20); last = performance.now(); }
  }
  postMessage(n);
};`;

const footprintMiB = () => {
  const pid = execSync("pgrep -f 'ms-playwright.*WebContent'", { encoding: 'utf8' }).trim().split('\n').at(-1);
  return Math.round(/phys_footprint: (\d+)/.exec(execSync(`footprint -f bytes ${pid}`, { encoding: 'utf8' }))[1] / 2 ** 20);
};

for (const [mib, nudgeMiB] of [[0, 0], [256, 0], [512, 0], [2048, 0], [2048, 1024]]) {
  const browser = await webkit.launch();
  const page = await browser.newPage();
  await page.goto('about:blank');
  const done = page.evaluate(([src, config]) => new Promise((resolve) => {
    window.worker = new Worker(URL.createObjectURL(new Blob([src])));
    window.worker.onmessage = (e) => resolve(e.data);
    window.worker.postMessage(config);
  }), [workerSource, { mib, nudgeMiB, ms: 5000 }]);
  await new Promise((r) => setTimeout(r, 4000));
  const used = footprintMiB();
  await done;
  console.log(`shared memory ${String(mib).padStart(4)} MiB, nudge ${String(nudgeMiB).padStart(4)} MiB: content process uses ${used} MiB`);
  await browser.close();
}
