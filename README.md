# ios-bigos

QEMU compiled to WebAssembly, running Linux in WebKit, with guest code compiled to new wasm modules at run time. The goal
is an iOS/iPadOS app; see [docs/spec/00-overview.md](docs/spec/00-overview.md).

## Run it

Needs Docker and Node 24.

```sh
npm ci
npx playwright install webkit
npm run engine     # builds the guest and QEMU into web/engine/
npm run serve      # then open http://127.0.0.1:8087/?autostart in Safari
npm test           # boots Linux in WebKit with the JIT on and off, and compares results
npm run bench      # JIT vs interpreter timings, written to results/
```

URL options: `jit=0`, `threshold=1500`, `memory=128`, `tb=64`.

## Layout

| Path | Contents |
|---|---|
| `engine/` | Pinned inputs, QEMU patches, guest image, Docker build |
| `web/` | The page: terminal, controller, built engine |
| `tests/` | Playwright tests, benchmark, local server |
| `spikes/` | Small experiments that settled design questions |
| `docs/spec/` | Specs |
