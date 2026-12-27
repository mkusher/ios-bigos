# ios-bigos

QEMU compiled to WebAssembly, running Linux in WebKit, with guest code compiled to new wasm modules at run time. The goal
is an iOS/iPadOS app; see [docs/spec/00-overview.md](docs/spec/00-overview.md).

## Run it

Needs Docker and Node 24.

```sh
npm ci
npx playwright install webkit
npm run test:bootstrap  # works before building QEMU
npm run engine     # builds the guest and QEMU into web/engine/
npm run serve      # then open http://127.0.0.1:8087/?autostart in Safari
npm test           # boots Linux in WebKit with the JIT on and off, and compares results
npm run bench      # JIT vs interpreter timings, written to results/
```

URL options: `jit=0`, `threshold=1500`, `memory=128`, `tb=64`.

## Tests

| Command | Scope | Requirements |
|---|---|---|
| `npm run test:bootstrap` | Isolation headers, worker memory, mobile layout, logo, bridge lifecycle, input validation and failures. Routes engine requests to fixtures. | Node, `npm ci`, Playwright WebKit |
| `npm run test:ios` | Unsigned Release build, app icons, logo, loopback configuration and bundled worker files | macOS and Xcode; no signing or device |
| `npm run test:probe` | Native WKWebView probe: loopback isolation, shared memory, 12,000 instances and finalization | macOS and Swift |
| `npm run test:probe -- DEVICE_ID BUNDLE_ID` | Relaunch the **installed** iOS probe and check its console output | Xcode, unlocked paired device and signed M0 app |
| `npm run test:app` | Build and install the app on a device, boot Linux there, check guest results and time the benchmarks. Options after `--`: `DEVICE_ID`, `--jit-off`, `--quick` | `npm run engine`, Xcode signing, unlocked device with Developer Mode |
| `npm run test:qemu` | Verify pins, patch hashes, engine file sizes and hashes, then boot Linux twice in WebKit | Bootstrap requirements plus `npm run engine` |
| `npm test` | Bootstrap and QEMU suites together | Same as `test:qemu` |

Playwright starts a dedicated loopback server on port 8088. Set `BIGOS_TEST_PORT` if needed.
The real guest test checks the serial prompt, `uname`, JIT activity and compilation failures.
It compares hashes and signed 64-bit arithmetic against Node references, then compares the full
`selfcheck` output between modes. The interpreter run can take several minutes. On macOS, close other
Playwright WebKit sessions so the footprint check measures the right process.

The native probe checks the synthetic workload only. Neither it nor desktop WebKit establishes
real iOS guest performance. See [verification](docs/spec/04-verification.md) for the device gates.

## Layout

| Path | Contents |
|---|---|
| `engine/` | Pinned inputs, QEMU patches, guest image, Docker build |
| `app/` | The iPhone and iPad app. Open `app/Bigos.xcodeproj`; it bundles `web/`, so build the engine first |
| `web/` | The page: terminal, controller, built engine |
| `tests/` | Playwright tests, benchmark, local server |
| `spikes/` | Small experiments that settled design questions |
| `docs/spec/` | Specs |
