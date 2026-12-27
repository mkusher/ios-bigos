// Does JSC report dropped TB instances through FinalizationRegistry? The backend's
// instance budget (tcg/wasm64.c: instance_done_gc) is only refilled by those callbacks.
// Plain objects are the control: if they are not reported either, the test is at fault.
const round = (x) => Math.round(x);
const tick = () => new Promise((r) => setTimeout(r, 0));
const tb = new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 1, 6, 1, 0x60, 1, 0x7f, 1, 0x7f,
  2, 0x14, 1, 3, 0x65, 0x6e, 0x76, 6, 0x6d, 0x65, 0x6d, 0x6f, 0x72, 0x79, 2, 3, 0x80, 0x80, 2, 0x80, 0x80, 2,
  3, 2, 1, 0, 7, 9, 1, 5, 0x73, 0x74, 0x61, 0x72, 0x74, 0, 0, 10, 6, 1, 4, 0, 0x20, 0, 0x0b]);
const memory = new WebAssembly.Memory({ initial: 32768, maximum: 32768, shared: true });
const N = 3000;

const kinds = {
  plainObject: () => ({ x: 1 }),
  instance: () => new WebAssembly.Instance(new WebAssembly.Module(tb), { env: { memory } }),
};
// Allocation patterns while waiting. `idle` is closest to QEMU, whose vCPU thread makes almost no JS garbage.
const pressures = {
  idle: () => {},
  smallObjects: () => { const j = []; for (let i = 0; i < 20000; i++) j.push({ i }); },
  bigBuffers: () => { new Uint8Array(16 << 20).fill(1); },
};

async function run(kind, pressure, viaTable) {
  let collected = 0, first = null;
  const t0 = performance.now();
  const reg = new FinalizationRegistry(() => { collected++; first ??= round(performance.now() - t0); });
  const table = new WebAssembly.Table({ element: 'anyfunc', initial: N });
  (function fill() {
    for (let i = 0; i < N; i++) {
      const o = kinds[kind]();
      reg.register(o, 0);
      if (viaTable) table.set(i, o.exports.start);  // what addFunction() does
    }
  })();
  await tick();
  if (viaTable) for (let i = 0; i < N; i++) table.set(i, null);  // removeFunction()
  while (performance.now() - t0 < 10000 && collected < N) { pressures[pressure](); await tick(); }
  postMessage({ kind: 'gc2', what: kind, pressure, viaTable, collected, of: N, firstMs: first, totalMs: round(performance.now() - t0) });
}

(async () => {
  for (const p of Object.keys(pressures)) await run('plainObject', p, false);
  for (const p of Object.keys(pressures)) await run('instance', p, true);
  postMessage({ kind: 'done' });
})().catch((e) => postMessage({ kind: 'done', error: String(e) }));
