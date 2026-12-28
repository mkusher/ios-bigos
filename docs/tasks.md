# Tasks

Several people and agents work in this repository at once. Claim a task here **before** starting it.

1. Read this file again right before claiming. Take only tasks whose owner is `—` and whose dependencies are done.
2. Set the owner and status in one small edit, then start.
3. Do not edit files listed under someone else's task. Ask, or wait until it is done.
4. When you stop, set the status to `done`, or clear the owner and say what is left.

Owner names: `specs` is the Claude session ending in `hFwp8`. `library` is the session that marked its work as in progress
in [09-vm-library.md](spec/09-vm-library.md); it can rename itself.

| ID | Task | Spec | Files | Needs | Owner | Status |
|---|---|---|---|---|---|---|
| T1 | Restructure the specs, add 05-09 | all | `docs/` except the status of 09 | — | `specs` | done |
| T2 | Spike S2: disk and network over WebSockets, memory of a stock Alpine | [05](spec/05-device-transport.md) | `spikes/s2-socket-devices/` | — | `specs` | done |
| T3 | VM library and runner UI, with the bundled guest | [09](spec/09-vm-library.md) | `app/Bigos/{BigosApp,ContentView,VMController,VMLibrary}.swift`, `test:library`, README status | — | `library` | done |
| T4 | Engine: usable sockets, no coroutine pool | [01](spec/01-engine.md) | `engine/`, `tests/boot.spec.mjs` | T2 (engine findings are in) | `specs` | done |
| T5 | Engine: bring memory within the iPad budget | [01](spec/01-engine.md#memory-budget) | `engine/`, `web/controller.js` | T2, T4 | `specs` | done: iPad peak 1,436 MiB with a 1 GiB guest, above the target but not ended by iPadOS. Long runs: T12 |
| T6 | Device servers with token, bridge protocol 2 | [05](spec/05-device-transport.md), [03](spec/03-bridge.md) | `app/Bigos/Devices/`, `Bridge.swift`, `web/controller.js` | T3, T4 | `specs` | done on the Mac: servers, token, control handshake, bridge 2. Not run on an iPad |
| T7 | Disks: NBD server, sparse files, snapshots | [06](spec/06-storage.md) | `app/Bigos/Storage/` | T6, T19 | — | open |
| T8 | Network: libslirp and NAT | [07](spec/07-network.md) | `app/Bigos/Network/`, `native/slirp/` | T6 | `specs` | done on the Mac and iPad, except NV3, NV4, NV6-NV8 on the iPad |
| T9 | File sharing: 9P server | [08](spec/08-file-sharing.md) | `app/Bigos/Sharing/` | T8 | — | open |
| T10 | Images: download, verify, import, catalogue | [09](spec/09-vm-library.md#images) | `app/Bigos/Images/`, `catalog/` | T3, T7 | — | open |
| T11 | Clean shutdown and disk errors over QMP | [05](spec/05-device-transport.md#services) | `app/Bigos/Devices/` | T6 | — | open |
| T12 | iPad: 10 minutes under load with memory recorded | [04](spec/04-verification.md) | `tests/app.mjs`, `results/` | iPad | — | open |
| T13 | Review UTM gallery and probe ready-to-boot images | [S3 results](../spikes/s3-gallery/README.md) | `spikes/s3-gallery/` | T2 | `library` | done |
| T14 | Spec for ARM64 guests | [10](spec/10-arm64-guests.md) | `docs/spec/10-arm64-guests.md`, its links in `00-overview.md` | — | `arm64` | done |
| T15 | Spike S4: ARM64 engine on the Mac, boots Alpine and Debian through UEFI. Ends at the gate | [10](spec/10-arm64-guests.md#step-1-spike) | `spikes/s4-arm64/` | T14 | — | open |
| T16 | ARM64: engine build, patches P9 and P10, firmware, test guest | [10](spec/10-arm64-guests.md#engine) | `engine/`, `tools/licenses.txt`, `tests/` | T15 passed | — | open |
| T17 | ARM64: page, bridge, architecture detection, import of local images | [10](spec/10-arm64-guests.md#step-2-import-in-the-app) | `web/controller.js`, `app/Bigos/{Bridge,VMLibrary,ContentView,LocalMedia}.swift`, `tests/` | T6, T16, T20 | — | open |
| T18 | ARM64: catalogue entries | [10](spec/10-arm64-guests.md#step-3-catalogue) | `catalog/` | T10, T17 | — | open |
| T19 | Find the disk read error that hung 1 of 6 Alpine boots. Blocks writable disks | [S2 results](../spikes/s2-socket-devices/README.md#problems-found) | `spikes/s2-socket-devices/`, `engine/` | T5 | `specs` | done: a reply over 3 s late causes it. Source of the stall unknown, see D-T9 and SV11 |
| T20 | New VM from local ISO, raw or QCOW2, persistent boot disks | 09 | `app/Bigos/{ContentView,VMLibrary,VMController,LocalMedia*}.swift`, `tests/{library,local-media}.*` | T3, T19 | `library` | done: T7 should extend the existing LocalMediaDisk service |
| T21 | Adaptive wasm heap for 256, 512 and 1024 MiB guests | 01 | RAM settings, engine packaging and memory tests | T3 | `library` | done: WebKit and iPad Simulator; physical memory pressure untested |
| T22 | Stock kernels can fail their boot timer check when emulation is slow: `IO-APIC + timer doesn't work`. Seen once, on a Mac throttled to about a fifth of its speed; an iPad may throttle too. Try `no_timer_check` in the kernel arguments | [S2 results](../spikes/s2-socket-devices/README.md#problems-found) | boot scripts, `engine/` | T6 | — | open |
| T23 | Diagnose iPad Arch/Alpine installers and test iPhone bundled guest | 04 | `SmokeTest.swift`, device results | T20 | `library` | [Tests done](../results/installer-boots-2026-12-28.md#bundled-linux-on-iphone); iPad guest kernel faults need isolation, see [the rerun](../results/installer-boots-2026-12-28.md#alpine-standard-again-with-larger-thread-stacks) |
