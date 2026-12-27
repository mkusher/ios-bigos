<p align="center">
  <img src="assets/branding/04-bigos-shell.svg" width="128" alt="Bigos Shell logo: a pan of stew with a terminal prompt for a face">
</p>

<h1 align="center">Bigos Shell</h1>

<p align="center">A <b>Big OS</b> on iOS and iPadOS, slow-cooked in WebAssembly.</p>

Bigos Shell boots a real x86_64 Linux on an iPad. It runs QEMU, compiled to WebAssembly, inside a `WKWebView`, and
turns busy guest code into new wasm modules while the VM runs. WebKit compiles those to machine code, so the app gets
JIT speed without any special entitlement.

It is a proof of concept with one question to answer: **is this fast and stable enough to build a product on?**

## Why "bigos"?

- **Big OS:** the app runs a big operating system on a small one.
- **[Bigos](https://en.wikipedia.org/wiki/Bigos):** a Polish hunter's stew of sauerkraut, cabbage, assorted meats and
  whatever else is at hand, simmered for hours.

The recipe here is similar. Put Linux, QEMU, Emscripten, WebKit and Swift in one pot, and keep it on the heat until it
boots. Like the stew, it gets better once warmed up: code that runs often is compiled.

## Status

The VM library and runner support the bundled Linux guest. Select **Bigos Linux** and tap
**Start**, or use **New VM** to save another RAM and JIT configuration. The sidebar lets you browse other
VMs while one runs. Each start uses a fresh copy of the bundled guest; stopping discards guest files.

It boots to a shell on an iPad Air 13-inch (M3) with iPadOS 27.2.1. First measurements there:

| Workload | Interpreter | JIT | Speed-up |
|---|---:|---:|---:|
| Boot to shell prompt | 27.5 s | 11.7 s | 2.4× |
| `sha256sum`, 16 MiB | 43.9 s | 1.18 s | 37× |
| `gzip` + `gunzip`, 2 MiB | 115 s | 4.81 s | 24× |
| Start 500 processes | 74.2 s | 15.4 s | 4.8× |

These are preliminary, and the interpreter column is a single run. See
[verification](docs/spec/04-verification.md#first-ipad-run-2026-12-27) for the method.

**Known limits**

- Memory is the main risk. WebContent memory reached 934 MiB in sampled measurements during boot and self-check,
  exceeding the 700 MiB target. Peak usage during benchmarks remains unmeasured.
- Stability is unproven. One JIT launch on the iPad ended before printing any test output, for an unknown reason; the
  next three passed. There has been no long run under load yet.
- It has not been tested on an iPhone yet.
- The guest is a minimal Linux 6.1 with BusyBox, one CPU, 64–192 MiB of RAM (128 by default) and a serial terminal. There is no networking,
  graphics or saved state.

## Architecture

```
┌ App process (Swift) ─────────────────────────────────────┐
│  SwiftUI views ── VMController ── LoopbackServer         │
└───────────────────────┬───────────────────┬──────────────┘
       control messages │                   │ page and engine files,
         (start, state, │                   │ http://127.0.0.1:<port>
         stats, errors) │                   │
┌ Web process (WebKit) ─┴───────────────────┴──────────────┐
│  Page: controller.js ── xterm.js terminal                │
│                              │ serial console            │
│  Workers: QEMU main loop, I/O and virtual CPU            │
│  Shared wasm memory: guest RAM, QEMU heap, code cache    │
└──────────────────────────────────────────────────────────┘
```

- **App** ([`app/`](app/Bigos)): starts and stops the VM and shows its state. `VMController` owns the web view.
  `LoopbackServer` serves the bundled files with the headers that make the page cross-origin isolated, which
  `SharedArrayBuffer` and therefore QEMU's threads require.
- **Page** ([`web/`](web)): loads the engine and guest files, builds the QEMU command line and connects the serial
  console to the terminal. Terminal output stays in the page; the app only exchanges control messages and key presses.
  The page also runs without the app, in a desktop browser.
- **Engine** ([`engine/`](engine)): QEMU with Kohei Tokunaga's WebAssembly backend, which is not merged upstream, plus
  three patches of our own. They add JIT settings and counters, keep memory in check, and stop dropped code from being
  recompiled too eagerly. It is built with Emscripten's
  [Asyncify](https://emscripten.org/docs/porting/asyncify.html), which lets wasm code pause and resume; QEMU's
  coroutines depend on it. The cost is a larger and slower engine.

### How the JIT works

```
guest x86 code ─→ QEMU translates a block ─┬─→ interpreter (rarely run code)
                                           └─→ new wasm module ─→ WebKit ─→ machine code (hot code)
```

1. QEMU translates each block of guest code to bytecode and to a small wasm module.
2. The block starts out in the interpreter, which counts its runs.
3. After 1,500 runs, the module is compiled and the block runs from there.
4. At 12,000 live modules, the oldest half are dropped to free memory. Blocks that stay busy earn their way back.

The JIT can be switched off to compare speed and check that both modes give the same results.

## Getting started

You need Docker and Node 24. The app also needs macOS and Xcode.

```sh
npm ci
npm run engine     # builds the guest and QEMU into web/engine/
```

**In Safari:** run `npm run serve`, then open <http://127.0.0.1:8087/?autostart>. URL options are `jit=0`,
`threshold=1500`, `memory=128` and `tb=64`.

**On an iPhone or iPad:** open `app/Bigos.xcodeproj`, choose your own development team and run it on a device with
iOS or iPadOS 26 or later. These signing steps are for the main app. The M0 probe is a separate Xcode project with its
own target, in [`spikes/m0-ios/`](spikes/m0-ios). Lockdown Mode turns WebAssembly off, so the VM cannot run with it.

## Tests

Run `npx playwright install webkit` once first.

| Command | What it checks | Also needs |
|---|---|---|
| `npm run test:bootstrap` | The page, its bridge and error handling, using a fake engine | |
| `npm run test:qemu` | Engine and license files, then boots Linux in WebKit with the JIT on and off | Engine |
| `npm test` | Both of the above | Engine |
| `npm run test:library` | VM settings, duplication, deletion and recovery from damaged configurations | Swift on macOS |
| `npm run bench` | JIT and interpreter timings on the Mac, written to `results/` | Engine |
| `npm run test:app` | Installs the app on a device, boots Linux, checks results and measures speed. Options after `--`: `DEVICE_ID`, `--jit-off`, `--quick` | Engine, signing, unlocked device in Developer Mode |
| `npm run test:ios` | Unsigned build of the M0 probe app and its resources | Xcode |
| `npm run test:probe` | WebKit features the engine relies on, in a native web view. Add `-- DEVICE_ID BUNDLE_ID` to use the probe installed on a device | Xcode |

The interpreter runs take several minutes. Close other Playwright WebKit sessions first, so that the memory check
measures the right process. Tests use port 8088; set `BIGOS_TEST_PORT` to change it.

## Project structure

| Path | Contents |
|---|---|
| [`app/`](app) | iPhone and iPad app; bundles `web/` |
| [`web/`](web) | Terminal page and controller. `engine/`, `vendor/` and `licenses/` inside it are generated |
| [`engine/`](engine) | Docker build, QEMU patches and guest image |
| [`tests/`](tests) | Browser and device tests, benchmark, local server |
| [`spikes/`](spikes) | Small experiments that settled design questions |
| [`docs/spec/`](docs/spec) | Design and test specs |
| [`tools/`](tools) | Scripts that copy the page's libraries and check the license files |
| [`assets/branding/`](assets/branding) | Logos |

For more detail, start with the [overview](docs/spec/00-overview.md), then the [engine](docs/spec/01-engine.md),
[app](docs/spec/02-host-app.md), [bridge](docs/spec/03-bridge.md) and [verification](docs/spec/04-verification.md) specs.

## Credits

- [QEMU](https://www.qemu.org), and Kohei Tokunaga's
  [WebAssembly backend](https://patchew.org/QEMU/cover.1769407033.git.ktokunaga.mail@gmail.com/) and
  [sample guest](https://github.com/ktock/qemu-wasm-sample/tree/tcgdev64)
- [Emscripten](https://emscripten.org), [xterm.js](https://xtermjs.org) and
  [xterm-pty](https://github.com/mame/xterm-pty)

## License

- **Our QEMU patches**, in [`engine/patches/`](engine/patches), are licensed under
  [GPL-2.0-or-later](engine/patches/LICENSE). Upstream code retains its original licenses.
- **Everything else in this repository** is licensed under [MIT](LICENSE), except for
  [one third-party license text](tools/vscode-LICENSE.txt).

Distributed builds contain third-party components subject to their respective licenses, including QEMU, Linux, BusyBox
and statically linked libraries such as GLib and the guest's C library. Redistribution may require copyright notices,
license texts, complete corresponding source code, build scripts, and additional materials required by applicable
licenses. Have distribution obligations reviewed before an App Store release.

[LICENSES.md](LICENSES.md) lists the identified third-party components and their licenses. The build collects license
texts and copyright notices in `web/licenses/`, which is bundled with the app.
