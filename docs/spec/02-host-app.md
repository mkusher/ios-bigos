# Host app

Swift, SwiftUI, no third-party Swift packages. Universal iPhone and iPad target.

**Deferred until [M1 passes](04-verification.md#m1-engine-build).** The [M0 target](../../spikes/m0-ios/README.md)
is a test harness. When M1 passes, create the app target, bundle the verified `web/` tree including
`vendor/` and `engine/`, and load `/index.html` without `autostart`. Let native initiate startup after
the protocol and capability checks. Repeat the host probe on a physical iPhone before accepting M2.

## Layout

```
app/                 Xcode project and Swift sources
  LoopbackServer.swift   VMController.swift   VMWebView.swift   ContentView.swift
web/                 copied into the app bundle as-is
  index.html  controller.js  vendor/ (xterm.js, xterm-pty)  engine/ (build output)
engine/              build.sh, patches/
spikes/  docs/
```

## LoopbackServer

Built on `Network.framework`; the S0 spike has a minimal version.

- **H1** Bind to `127.0.0.1` only, on a system-chosen port.
- **H2** Serve only files listed in a manifest built from the bundle. `GET` and `HEAD` only. Never turn a request path
  into a file path.
- **H3** Reject requests whose `Host` is not `127.0.0.1:<port>`.
- **H4** Send on every response:
  ```
  Cross-Origin-Opener-Policy: same-origin
  Cross-Origin-Embedder-Policy: require-corp
  Cross-Origin-Resource-Policy: same-origin
  X-Content-Type-Options: nosniff
  ```
- **H5** Serve `.wasm` as `application/wasm` so streaming compilation works. Send large files in chunks.
- **H6** iOS can invalidate the listener while the app is suspended. On return to the foreground, rebind the **same**
  port, because the port is part of the page's origin and workers may still load scripts.

Other apps on the device can connect to this port. That is acceptable while it serves only public bundle files. Before
it ever serves user disks, add a per-launch secret.

A changing port also means a new origin, and so empty web storage, on every launch. The POC stores nothing. Persistent
disks will need a fixed port or native storage.

M0 served loopback successfully with `NSAppTransportSecurity.NSAllowsLocalNetworking` on iPadOS 27.2.1.
Verify absence of a local-network prompt visually on first launch. After 61.414 seconds hidden, the
original page loaded a fresh worker and observed its shared-memory write. H6 still needs a test where
the listener actually fails, and H13 needs a running guest.

## VMWebView

- **H7** Allow navigation only to our own origin. All assets are bundled; no CDN.
- **H8** Leave JIT-affecting preferences at their defaults. In particular, do not set
  `WKWebpagePreferences.securityRestrictionMode`.
- **H9** `isInspectable = true` in debug builds only.

## VMController

```
idle ──start──▶ loading ──booting event──▶ booting ──first serial output──▶ running
                   │                  │                               │
                   └──────────────────┴────────── error ──────────────┴──▶ failed(reason) ──start──▶ loading
```

- **H10** While loading, validate `hello` and call `window.bigos.start(config)` once for the active view.
  Remain in `loading` until the page reports `booting`. Fail with a readable reason when:

  | Check | Message |
  |---|---|
  | `WebAssembly` undefined | WebAssembly is unavailable. Lockdown Mode turns it off. |
  | `crossOriginIsolated` false or `SharedArrayBuffer` undefined | Shared memory is unavailable. |
  | Shared heap allocation throws | Not enough memory for this VM. |

- **H11** Implement `webViewWebContentProcessDidTerminate`. Show "The VM was stopped by iOS, probably to free memory",
  with the last counters received. No automatic restart, which could loop.
- **H12** Stop means discarding the web view. QEMU's `quit` command does not work under Emscripten yet.
- **H13** Disable the idle timer while running. In the background the VM freezes; on return it either continues or H11
  applies. The guest clock may be wrong afterwards.

## UI

One screen: terminal, Start/Stop, a JIT toggle (takes effect at next start) and a collapsible stats panel. On iPhone, a
key row above the keyboard provides Esc, Ctrl, Tab and arrows. Hardware keyboards work through the web view.

## Review — 2026-12-27

The static bundle manifest and origin checks fit the POC. The main open questions concern recovery:

- **H6 — Port unavailable after suspension.** If the original listener cannot be restored, invalidate
  the session and show a restart action. On explicit restart, bind a new port and load a fresh web view.
  Test this by occupying the old port before foregrounding the app.
- **H7 — Resource loading.** Specify request size limits and connection timeouts. Test a Content Security
  Policy that permits the required wasm compilation and worker scripts while blocking external resources.
- **H10 — Startup.** Define deadlines for
  page load, engine startup and guest boot. Keep first serial output distinct from a usable shell.
- **H11 — Termination.** The callback does not identify the cause. Suggested message: “The VM process
  stopped unexpectedly. This may be caused by memory pressure.” Retain the last counters and startup phase.
- **H12–H13 — Cleanup.** Specify Stop from loading, booting and running. Cancel timers, detach handlers,
  restore the idle timer and ignore callbacks from discarded views. Repeat Start/Stop 20 times and check
  for surviving workers, stale updates and rising WebContent memory after teardown.
