// Mimics what QEMU's wasm64 TCG backend does per hot translation block (TB): build a tiny
// module, compile + instantiate it synchronously in a worker, import the shared 2 GiB heap,
// and keep up to MAX_INSTANCES (12000 in the v4 patch series) of them alive.
const uleb = (n) => { const o = []; do { let b = n & 0x7f; n >>>= 7; if (n) b |= 0x80; o.push(b); } while (n); return o; };
const sleb = (n) => { const o = []; for (;;) { const b = n & 0x7f; n >>= 7; if ((n === 0 && !(b & 0x40)) || (n === -1 && (b & 0x40))) { o.push(b); return o; } o.push(b | 0x80); } };
const str = (s) => [s.length, ...new TextEncoder().encode(s)];
const section = (id, body) => [id, ...uleb(body.length), ...body];

// start(ptr): acc = u64[ptr]; repeat u32[ptr+8] times { acc = acc * 31 + k (x pad) }; u64[ptr] = acc
function tbModule(k, pad) {
  const step = [];
  for (let i = 0; i < pad; i++) step.push(0x20, 1, 0x42, 31, 0x7e, 0x42, ...sleb(k + i), 0x7c, 0x21, 1);
  const code = [
    2, 1, 0x7e, 1, 0x7f,                               // locals: i64 acc (1), i32 n (2)
    0x20, 0, 0x29, 3, 0, 0x21, 1,                      // acc = i64.load ptr
    0x20, 0, 0x28, 2, 8, 0x21, 2,                      // n = i32.load ptr+8
    0x03, 0x40, ...step,
    0x20, 2, 0x41, 1, 0x6b, 0x22, 2, 0x0d, 0, 0x0b,    // if (--n) continue
    0x20, 0, 0x20, 1, 0x37, 3, 0,                      // i64.store ptr, acc
    0x41, 0, 0x0b,
  ];
  return new Uint8Array([
    0, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
    ...section(1, [1, 0x60, 1, 0x7f, 1, 0x7f]),
    ...section(2, [1, ...str('env'), ...str('memory'), 2, 3, ...uleb(32768), ...uleb(32768)]),
    ...section(3, [1, 0]),
    ...section(7, [1, ...str('start'), 0, 0]),
    ...section(10, [1, ...uleb(code.length), ...code]),
  ]);
}

const round = (x, d = 2) => Number(x.toFixed(d));

(async () => {
  const memory = new WebAssembly.Memory({ initial: 32768, maximum: 32768, shared: true });
  const view = new DataView(memory.buffer);
  const make = (k, pad) => new WebAssembly.Instance(new WebAssembly.Module(tbModule(k, pad)), { env: { memory } }).exports.start;

  // 1. Compile + instantiate churn, up to the backend's instance cap.
  const target = 12000, live = [];
  let error = null, mark = performance.now();
  const batches = [];
  for (let i = 0; i < target; i++) {
    try { live.push(make(i, 24)); } catch (e) { error = `${e.name}: ${e.message}`; break; }
    if ((i + 1) % 3000 === 0) { const t = performance.now(); batches.push(round((t - mark) * 1000 / 3000, 1)); mark = t; }
  }
  postMessage({ kind: 'instances', target, reached: live.length, moduleBytes: tbModule(0, 24).length, usPerInstanceByBatch: batches, error });

  // 2. Short calls across many distinct TBs: JS->wasm call cost with everything still cold.
  view.setUint32(8, 1, true);
  let t0 = performance.now(), calls = 0;
  for (let r = 0; r < 100; r++) for (const f of live) { f(0); calls++; }
  postMessage({ kind: 'calls', calls, nsPerCall: round((performance.now() - t0) * 1e6 / calls, 1) });

  // 3. One hot TB: shows tier-up from interpreter to optimised machine code.
  const hot = make(7, 24), iters = 2_000_000, samples = [];
  view.setUint32(8, iters, true);
  for (let i = 0; i < 6; i++) { t0 = performance.now(); hot(0); samples.push(round(iters * 24 * 2 / ((performance.now() - t0) * 1e6), 2)); }
  postMessage({ kind: 'hotLoop', gigaOpsPerSec: samples });
  postMessage({ kind: 'done' });
})().catch((e) => postMessage({ kind: 'done', error: String(e) }));
