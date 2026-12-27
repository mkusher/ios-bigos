# Host app

Swift and SwiftUI, iPad. No third-party Swift packages; libslirp is the only native C library planned. The page server, web
view and VM lifecycle below are built. The library UI is specified in [09](09-vm-library.md).

## Code structure

```
app/Bigos/
  BigosApp.swift  ContentView.swift  VMLibrary.swift     library and screens
  VMController.swift  Bridge.swift  LoopbackServer.swift  one VM session
  Devices/     DeviceServer (WebSocket, token), NBD, QMP    → 05, 06
  Storage/     disk files, snapshots, qcow2 import          → 06
  Network/     NetworkService, wrapper around libslirp      → 07
  Sharing/     9P server, folder bookmarks                  → 08
  Images/      downloads, checks, catalogue                 → 09
native/slirp/  libslirp build and the GLib stand-in         → 07
catalog/       images.json                                  → 09
web/           page, bundled as is
engine/        build.sh, patches/, guest/
```

- **A1** The protocol servers (NBD, 9P, frames, qcow2) must not import UIKit, SwiftUI or WebKit. They take bytes and return
  bytes, so they can be tested on a Mac without an iPad or a web view.
- **A2** `VMController` owns one session: web view, `DeviceServer`, open disks and folder access. Ending the session, for
  whatever reason, releases all of them in the order given in [D-T8](05-device-transport.md#requirements).
- **A3** Every callback checks that it belongs to the current session. A late message from a discarded one is ignored.

## LoopbackServer

- **H1** Bind to `127.0.0.1` only, on a system-chosen port.
- **H2** Serve only files found in the bundle at start. `GET` and `HEAD` only. Never turn a request path into a file path.
- **H3** Reject requests whose `Host` is not `127.0.0.1:<port>`.
- **H4** Send on every response:
  ```
  Cross-Origin-Opener-Policy: same-origin
  Cross-Origin-Embedder-Policy: require-corp
  Cross-Origin-Resource-Policy: same-origin
  X-Content-Type-Options: nosniff
  ```
- **H5** Serve `.wasm` as `application/wasm`. Send large files in chunks. Limit request size and time.
- **H6** iPadOS can invalidate the listener while the app is suspended. On return to the foreground, rebind the **same** port,
  because it is part of the page's origin. If that fails, end the session. The next start takes a **new** port.

This server never serves user data. That goes through [DeviceServer](05-device-transport.md), which requires a token.

## Web view

- **H7** Allow navigation only to our own origin. All assets are bundled; no CDN.
- **H8** Leave JIT-affecting preferences at their defaults. In particular, do not set
  `WKWebpagePreferences.securityRestrictionMode`.
- **H9** `isInspectable = true` in debug builds only.

## VMController

```
idle ──start──▶ loading ──booting event──▶ booting ──first serial output──▶ running ──▶ stopped
                   │                  │                               │
                   └──────────────────┴────────── error ──────────────┴──▶ failed(reason) ──start──▶ loading
```

- **H10** After a valid `hello`, call `window.bigos.start(config)` once. Remain in `loading` until the page reports `booting`.
  Allow 60 s for loading and 120 s for the first output. Fail with a readable reason when:

  | Check | Message |
  |---|---|
  | `WebAssembly` undefined | WebAssembly is unavailable. Lockdown Mode turns it off. |
  | `crossOriginIsolated` false or `SharedArrayBuffer` undefined | Shared memory is unavailable. |
  | Error `out_of_memory` | Not enough memory for this VM. |

- **H11** When the web process ends, show "The VM process stopped unexpectedly. This may be caused by memory pressure.", with the
  last counters received. No automatic restart, which could loop.
- **H12** Force Stop discards the web view; QEMU's `quit` does not work under Emscripten. [L7](09-vm-library.md#managing-vms)
  adds a clean shutdown before it.
- **H13** Disable the idle timer while a VM runs. In the background the VM freezes. On return it continues, or H6 or H11
  applies. The guest's clock may be wrong afterwards.

## Known gaps

| Gap | Requirement |
|---|---|
| The page never sends `out_of_memory`, so that message cannot appear | H10 |
| After a failed rebind, the server keeps asking for the old port until the app restarts | H6 |
| The page keeps all serial output in one growing string. Keep the last 1 MiB | [B7](03-bridge.md#rules) |
| iPhone is still an allowed device in the Xcode project | D7 in the [overview](00-overview.md#decisions) |

## Terminal

The terminal, a key row with Esc, Tab, Ctrl and arrows, and a stats panel. Hardware keyboards work through the web view.
Everything around it is in [09](09-vm-library.md#screens).
