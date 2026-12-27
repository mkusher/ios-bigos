# ios-bigos POC: overview

Status (2026-12-27): **M0 passed on iPad. The app in `app/` now boots the M1 engine on the same iPad. The M1 and M2 checklists are still open.**

The [physical iPad probe](../../spikes/m0-ios/README.md) demonstrated the WebKit features required
for this approach. It ran synthetic wasm modules. Guest correctness, stability and JIT speedup remain open.

## Goal

An iOS/iPadOS app that runs a VM with QEMU compiled to WebAssembly inside a `WKWebView`. Hot guest code is
translated to new wasm modules at run time, which WebKit then compiles to machine code.

This works because an ordinary app may not create executable memory, but WebKit's content process may. Any wasm
module handed to WebKit gets its optimising compiler, with no special entitlement for the app.

**The POC answers one question: on a real device, is QEMU with run-time wasm modules fast and stable enough to be
worth building a product on?**

## Scope

| In | Out |
|---|---|
| One bundled x86_64 Linux guest (kernel + BusyBox) | User-supplied images, ISO install, Windows |
| Serial terminal | Graphics, audio, USB |
| 1 vCPU | SMP |
| JIT on/off switch and live counters | Snapshots, persistent disks |
| iPhone and iPad, foreground only | Networking, background execution, App Store release |

## Architecture

```
┌ App process (Swift) ─────────────────────────────┐
│ SwiftUI shell ── VMController ── LoopbackServer  │  static bundle files, COOP/COEP headers
└──────────┬──────────────────────────┬────────────┘
     bridge│(03-bridge.md)            │http://127.0.0.1:<port>
┌ WebContent process (WebKit, has JIT)┴────────────┐
│ Page: xterm.js, controller                       │
│ Workers (Emscripten pthreads):                   │
│   QEMU main loop · I/O · vCPU thread             │
│     vCPU: guest code → TCG IR → TCI (cold)       │
│                               → new wasm (hot)   │
│ Shared wasm memory: guest RAM, QEMU heap, TBs    │
└──────────────────────────────────────────────────┘
```

## Decisions

| # | Decision | Why | Alternative kept open |
|---|---|---|---|
| D1 | Use Kohei Tokunaga's wasm64 TCG backend, v4 series | It already does what the goal describes. QEMU master has no wasm backend; the series is not merged | A newer port, e.g. in `thingino/qemu-web` |
| D2 | Build with `--enable-wasm64-32bit-address-limit` | Memory64 failed validation on macOS and iPadOS 27.2.1. This keeps 64-bit guests but emits wasm32, capped at 4 GiB | Native wasm64 once supported |
| D3 | Serve the page from `http://127.0.0.1` | Both S0 and M0 exposed `SharedArrayBuffer` on loopback and confirmed worker writes | Custom scheme (below) |
| D4 | Linux on x86_64, serial only | The backend author's sample targets it, so failures are ours and not the guest's | aarch64 or riscv64 guest |
| D5 | Deployment target iOS 26, primary test OS iOS 27 | Few engine versions to support. The technical floor is about iOS 18, where WebKit's cap on array memory rose from 2 GB to 16 GB | Lower it after the POC |
| D6 | Asyncify, as upstream | QEMU's wasm coroutines are built on it | JSPI, available from iOS 27 |

**On D3.** The custom scheme needs no server and shared memory works there, but `SharedArrayBuffer` is undefined, so
Emscripten needs a shim in every worker. WebKit's source also states that scheme-handler loads skip COOP and
"cannot stay cross-origin isolated", so this could break in an update. Plain HTTP is safe here: WebKit's Enhanced
Security heuristic, which can disable the JIT, exempts loopback addresses.

## Milestones

Each one ends with a go/no-go check, defined in [04-verification.md](04-verification.md).

| | Deliverable | Risk it retires |
|---|---|---|
| S0 ✅ | [Host probe on macOS WebKit](../../spikes/s0-webkit-host/README.md) | Isolation, threads, instance limits |
| M0 ✅ iPad | [Physical iPad Air M3 results](04-verification.md#m0-host-probe-on-a-device) | Worker sharing, compilation, collection and resume on one device |
| M1 — in progress | QEMU wasm build; boots in Node, then desktop Safari | Toolchain, backend correctness on WebKit |
| M2 — in progress | Build the iOS app around the verified M1 bundle and boot to a shell | Integration on iPhone and iPad |
| M3 | JIT vs interpreter measurements on a device | **The POC question** |
| M4 | JIT tuning, only if M3 shows it is worthwhile | Performance headroom |

### When to resume iOS work

Finish the [M1 checklist](04-verification.md#m1-engine-build) first. Record the tested manifest and
JIT-on/off results together. Then create `app/` using the [host spec](02-host-app.md) and
[bridge contract](03-bridge.md). Keep `spikes/m0-ios/` as a standalone regression probe.

## Main risks

| Risk | Impact | Response |
|---|---|---|
| iOS kills the content process for memory. A WebKit engineer cites a soft limit of about 1.5 GB on iPhone | VM vanishes without an error | **Top risk.** 128 MiB guest, capped TB cache, garbage-collection fix ([P4](01-engine.md#our-patches)). macOS still peaks at up to 1.4 GiB; measure in M2 |
| WebKit's optimising compiler uses excessive memory on large functions (WebKit bug 304810). Asyncify enlarges functions | Crash shortly after start | Check largest function size in M1; exclude or split offenders |
| The unmerged backend has bugs that only appear on WebKit | Guest hangs or corrupts data | Compare against interpreter-only mode, which is always available |
| JIT gain is small because guest code is cold or helper-heavy | POC answer is "no" | M3 measures this directly |
| Lockdown Mode disables WebAssembly | App cannot run | Detect and explain |

## Before any distribution

Not POC work, but these can stop a release:

- **App Review.** Guideline 4.7 allows "PC emulator apps" to offer games for download. Whether run-time code
  generation inside WebKit is acceptable under 2.5.2 is untested. Apple rejected UTM SE, which has no JIT, before approving it.
- **Licensing.** QEMU is GPLv2, and GPL compatibility with App Store terms is disputed. Get legal advice. The build
  bundles license texts and notices, but does not yet package the complete corresponding source for the GPL and LGPL components, or
  what is needed to relink the LGPL libraries. The app also has no screen that shows the licenses. Components are listed
  in [LICENSES.md](../../LICENSES.md).

## Sources

- Backend series: <https://patchew.org/QEMU/cover.1769407033.git.ktokunaga.mail@gmail.com/>
- Sample guest and page: <https://github.com/ktock/qemu-wasm-sample/tree/tcgdev64>
- iOS memory limit: <https://bugs.webkit.org/show_bug.cgi?id=277848>
- iOS limits survey (third party): <https://github.com/PowerBeef/discpress/blob/main/docs/ios/limits.md>
- App Review Guidelines: <https://developer.apple.com/app-store/review/guidelines/>
- WebKit source, `main` on 2026-12-26: `WebPageProxy.cpp`, `EnhancedSecurityTracking.cpp`

## Review — 2026-12-27

**After M0:** The iPad passed the host feasibility check. The following questions remain open:

- **iPhone follow-up — Can the device fit a useful VM?** Agree on a minimum viable fixed heap using the engine budget.
  Measure how much memory can be written on each device. If a smaller heap is needed, confirm it can boot
  the guest before treating the device as supported.
- **M1 — Is execution correct?** Compare both modes against independently generated expected results.
  The interpreter and JIT share enough code that agreement alone cannot establish correctness.
- **M2 — Can the JIT keep compiling?** Require repeated eviction and recovery under real guest load.
  Delayed finalization can leave the VM responsive while new blocks run only on the interpreter.
- **M3 — Is the gain worth pursuing?** Set the decision rules before collecting results, including how
  the UTM SE comparison affects a Go decision and when to stop M4 tuning.

These are proposed changes to the milestone gates. See the review in
[Verification](04-verification.md#review--2026-12-27) for suggested tests.
