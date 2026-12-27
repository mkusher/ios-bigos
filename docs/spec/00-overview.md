# Bigos Shell: overview

An iPad app that runs Linux virtual machines. QEMU is compiled to WebAssembly and runs inside a `WKWebView`. Hot guest code
becomes new wasm modules at run time, which WebKit compiles to machine code. This works because an ordinary app may not
create executable memory, but WebKit's content process may.

The [proof of concept](../poc-results.md) showed that this is fast enough. It is now being extended into a usable app:
persistent VMs, images from the internet, networking and shared folders.

**Who does what is in [tasks.md](../tasks.md).** Claim a task there before starting it.

## Specs

| Spec | Covers | State |
|---|---|---|
| [01 Engine](01-engine.md) | QEMU build, patches, JIT, memory budget | Built; changes needed |
| [02 Host app](02-host-app.md) | Page server, web view, VM lifecycle, code structure | Built; being extended |
| [03 Bridge](03-bridge.md) | Messages between app and page | Version 1 built, version 2 designed |
| [04 Verification](04-verification.md) | Tests and exit checks per phase | — |
| [05 Device transport](05-device-transport.md) | How QEMU reaches files and sockets in the app | Proven in a spike |
| [06 Storage](06-storage.md) | Disks, snapshots, qcow2 import | Designed, reading proven |
| [07 Network](07-network.md) | NAT, port forwarding | Designed, frames proven |
| [08 File sharing](08-file-sharing.md) | iPad folders in the guest | Designed |
| [09 VM library](09-vm-library.md) | Managing VMs, downloading images | First part in progress |
| [10 ARM64 guests](10-arm64-guests.md) | Images built for `aarch64` | Accepted; boot design tested, not built |

## Scope

| In | Out |
|---|---|
| iPad, iPadOS 26 or later, app in the foreground | iPhone |
| x86_64 Linux guests with a serial console; [ARM64](10-arm64-guests.md) ones next | Windows, other architectures, graphics, audio, USB |
| Several saved VMs, one running at a time | Several running VMs, more than one CPU |
| Persistent disks, snapshots of stopped VMs | Saving a running VM |
| Outgoing network, port forwarding, shared folders | Bridged network, running in the background |
| Images from a catalogue, a URL or Files | Container images, UTM packages |

"UTM-like" means the way VMs and images are managed. It does not mean UTM's range of guests: many UTM images
need a display, and will not run here.

## Architecture

```
┌ App process (Swift) ─────────────────────────────────────────────────┐
│ Library UI ── VMLibrary ── ImageStore ── downloads                   │
│     │                                                                │
│ VMController ── LoopbackServer (page and engine, public)             │
│     │       └── DeviceServer (token)                                 │
│     │             ├ disk ──── NBD ───── sparse files                 │
│     │             ├ net ───── frames ── libslirp ─┬─ internet        │
│     │             └ control ─ QMP                 └─ 9P file server ─┼─ shared folders
└─────┼───────────────────┬────────────────────────────────────────────┘
      │ bridge            │ WebSockets on 127.0.0.1
┌─────┴───────────────────┴──── Web process (WebKit, has the JIT) ─────┐
│ Page: controller.js, xterm.js, Emscripten sockets                    │
│ Workers: QEMU main loop, I/O, virtual CPU                            │
│ Shared wasm memory: guest RAM, QEMU heap, code cache                 │
└──────────────────────────────────────────────────────────────────────┘
```

The rule behind it: **the web process computes, the app process owns everything outside.** Files, sockets and permissions
stay in the app, behind servers for standard protocols. A bug in QEMU, which runs untrusted guest code, then meets two
barriers: WebKit's sandbox and those servers' checks.

## Decisions

| # | Decision | Why |
|---|---|---|
| D1 | Kohei Tokunaga's wasm TCG backend, v4 series | Does what the goal describes. Not merged upstream when we pinned it |
| D2 | `--enable-wasm64-32bit-address-limit` | WebKit lacks Memory64. Keeps 64-bit guests, capped at 4 GiB |
| D3 | Serve the page from `http://127.0.0.1` | `SharedArrayBuffer` is available there, and not on a custom scheme |
| D4 | x86_64 Linux over a serial console, then ARM64 | One target that works first. ARM64 was added on 2026-12-27 for images that exist only for it |
| D5 | iPadOS 26 or later; test on 27 | Few engine versions to support |
| D6 | Asyncify | QEMU's coroutines on wasm are built on it |
| D7 | iPad only | Decided 2026-12-27. iPhones have less memory, and memory is the tightest limit |
| D8 | Devices as standard protocols over loopback WebSockets | See [05](05-device-transport.md). Almost no QEMU changes |
| D9 | One running VM | Memory |

## Phases

Each ends with its checks in [verification](04-verification.md). Phase A comes first because everything else adds memory use.

| Phase | Result for the user | Main risk it settles |
|---|---|---|
| A Foundation | Same as today, but stable. Engine with working sockets and lower memory use | Does a full distribution fit in an iPad's memory? |
| B Network | `ping`, `wget` and `apk add` work in the bundled guest | Speed through the page's main thread |
| C Disks and images | Download Alpine, install it, restart, still there | Data safety, suspension |
| D File sharing | An iPad folder in the guest | Confinement to the folder |
| E Finish | Snapshots, more images, clean shutdown everywhere | — |

The VM library with the bundled guest does not depend on phase A and is developed alongside it.

## Main risks

| Risk | Response |
|---|---|
| **iPadOS kills the web process for memory.** The bundled guest peaked at 934 MiB on an iPad. Stock Alpine peaked between 1.1 and 2.3 GB on a Mac | Phase A gate. See the [memory budget](01-engine.md#memory-budget) |
| A full distribution is slow: Alpine took 230 s to its login prompt on an M4 Mac | Measure on the iPad in phase A. Prefer ready-made disk images over installers. Tune the JIT threshold |
| The page's main thread carries terminal, disk and network | Measure in B. Fallback: shared-memory queues |
| Suspension breaks disk connections | Test reconnecting before writable disks ship |
| The unmerged QEMU backend has bugs | Interpreter mode is always available for comparison |
| The app becomes a way out of the guest | Token, strict servers, no route to the iPad's own `127.0.0.1` |

## Before any distribution

- **App Review.** Guideline 4.7 allows "PC emulator apps" to offer games for download. Whether downloading operating systems and
  generating code inside WebKit is accepted (2.5.2) is untested. Apple rejected UTM SE, which has no JIT, before
  approving it.
- **Licensing.** QEMU is GPLv2, and its compatibility with App Store terms is disputed. Get legal advice. The build bundles
  license texts, but not the complete corresponding source, nor what is needed to relink the LGPL libraries. The app has
  no screen that shows the licenses. Components are in [LICENSES.md](../../LICENSES.md); add libslirp when it is linked.
- **Downloaded images** come from their publishers under their own terms. We do not host them.

## Sources

- Backend series: <https://patchew.org/QEMU/cover.1769407033.git.ktokunaga.mail@gmail.com/>
- Sample guest and page: <https://github.com/ktock/qemu-wasm-sample/tree/tcgdev64>
- iOS memory limit: <https://bugs.webkit.org/show_bug.cgi?id=277848>
- App Review Guidelines: <https://developer.apple.com/app-store/review/guidelines/>
- UTM's sharing options, for comparison: <https://docs.getutm.app/settings-qemu/sharing/>
- NBD protocol: <https://github.com/NetworkBlockDevice/nbd/blob/master/doc/proto.md>
