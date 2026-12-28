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

Select **Bigos Linux** and tap **Start** for the bundled guest. Its filesystem resets on every start.
For a persistent VM, choose **New VM → Choose ISO or Disk Image…** in Files. Use an x86_64 BIOS
image with a serial console on `ttyS0`. Graphical and UEFI-only guests are unsupported.

- **ISO installer:** choose the size of the blank disk. Install to `/dev/vda`, shut down inside the guest,
  then turn off **Edit → Boot from ISO** and start again. **Alpine virt serial console** types the
  Alpine virt boot arguments automatically.
- **Raw or QCOW2 disk:** Bigos makes a private writable disk, leaving the selected file untouched.
  Raw images need a `.raw`, `.img` or `.bin` extension. Use standalone QCOW2 v2/v3 images without
  encryption, backing files, Zstandard compression or extended L2 entries.

Disk support is experimental. Keep a separate copy of important data. Force Stop can corrupt an active filesystem.

Bundled Linux on physical devices running iPadOS or iOS 27.2.1:

| Device | Workload | Interpreter | JIT | Speed-up |
|---|---|---:|---:|---:|
| iPad Air 13-inch (M3) | Boot to shell prompt | 27.5 s | 11.7 s | 2.4× |
| iPhone 13 mini | Boot to shell prompt | 53.4 s | 19.6 s | 2.7× |
| iPhone 13 mini | Boot + self-check | 451.6 s | 53.2 s | 8.5× |
| iPad Air 13-inch (M3) | `sha256sum`, 16 MiB | 43.9 s | 1.18 s | 37× |
| iPad Air 13-inch (M3) | `gzip` + `gunzip`, 2 MiB | 115 s | 4.81 s | 24× |
| iPad Air 13-inch (M3) | Start 500 processes | 74.2 s | 15.4 s | 4.8× |

These results are preliminary. The [iPad tests](docs/poc-results.md#first-ipad-run) used one interpreter run and
multiple JIT runs. The [iPhone tests](docs/poc-results.md#iphone-13-mini) used one run per mode.

**Known limits**

- Memory is the main risk. WebContent memory reached 934 MiB in sampled measurements during boot and self-check,
  exceeding the 700 MiB target. Peak usage during benchmarks remains unmeasured.
- Stability is unproven. One JIT launch on the iPad ended before printing any test output, for an unknown reason; the
  next three passed. There has been no long run under load yet.
- Longer workloads remain untested on the iPhone 13 mini.
- The bundled guest is a minimal Linux 6.1 with BusyBox. VMs have one CPU and a serial terminal. Choose 64–192, 256,
  512 or 1024 MiB in **New VM → Hardware → Memory** or **Edit**. The two largest sizes are experimental:
  iPadOS may terminate the VM under memory pressure. See [heap sizes](docs/spec/01-engine.md#memory-budget).
  VMs reach the internet over IPv4
  and can forward ports, see [network](docs/spec/07-network.md). There are no graphics or saved state.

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
  five patches of our own. They add JIT settings and counters, keep memory in check, enlarge thread stacks, and stop dropped code from being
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
| `npm run test:native` | The app's device servers on the Mac against allowed and hostile clients | Swift on macOS |
| `npm run test:devices` | The engine in WebKit connected to the app's device servers | Engine, Swift on macOS |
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

For more detail, start with the [overview](docs/spec/00-overview.md), which lists all specs. Open work and who is doing it
is in [tasks.md](docs/tasks.md).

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
