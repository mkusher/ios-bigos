# Device transport

Status: **server, token and page side built, tested on macOS** with the real engine (`npm run test:native`, `npm run test:devices`).
Nothing here has run on an iPad. The code is in `app/Bigos/Devices/` and `web/controller.js`. Disk replies slower than 1 s are logged on the
page's side only; the disk server's half of D-T9 belongs to T7.

Disks, networking and file sharing all need the same thing: QEMU, in the web process, talking to files and sockets that
only the app process can open. This spec defines that connection once.

## Design

```
┌ Web process ────────────────────────┐        ┌ App process ───────────────────────┐
│ QEMU nbd / stream / qmp             │        │ DeviceServer                       │
│   └ socket() → Emscripten SOCKFS    │        │   ├ disk     NBD      → disk files │
│       └ WebSocket, on the page's    │◀──────▶│   ├ net      frames   → libslirp   │
│         main thread                 │ 127.0. │   └ control  QMP      → VM state   │
└─────────────────────────────────────┘ 0.1    └────────────────────────────────────┘
```

QEMU already has clients for standard protocols. Emscripten turns each of QEMU's TCP connections into a WebSocket carrying
the same bytes. So the app only has to serve those protocols; QEMU itself needs no new device code.

| # | Decision | Why | Fallback |
|---|---|---|---|
| TD1 | QEMU's own NBD, `stream` and QMP clients over WebSockets | Standard protocols, almost no QEMU changes, testable from Node on a Mac | Own backends with ring buffers in shared memory, if the page's main thread proves too slow |
| TD2 | One loopback port per service | Emscripten passes QEMU only an address and a port, not a path | — |
| TD3 | Separate from `LoopbackServer` | That one serves public files without a secret. This one reaches user data | — |

## Services

| Service | Protocol | QEMU side | Spec |
|---|---|---|---|
| one per disk | NBD, one export | `-blockdev driver=nbd` | [06](06-storage.md) |
| `net` | Ethernet frames, each after a 32-bit big-endian length | `-netdev stream` | [07](07-network.md) |
| `control` | QMP | `-chardev socket` + `-mon mode=control` | below |

`control` lets the app ask for a clean shutdown (`system_powerdown`), pause and continue, and learn about disk errors and
guest shutdown. The app sends only commands from a fixed list, built from typed values. So far it only negotiates and asks for the run
state; the rest is T11.

## Requirements

- **D-T1** Start one `DeviceServer` per VM start and close it when the VM ends. Bind to `127.0.0.1` only, on ports chosen by the system.
- **D-T2** Accept at most one connection per service; each disk is a service with its own port. A new connection with the right token
  replaces the old one: only QEMU has the token, so it has given up on the first.
- **D-T3 Token.** Create 32 random bytes per VM start. The page receives the token in its [start configuration](03-bridge.md) and
  sends it as a WebSocket subprotocol: `binary, bigos.<token in hex>`. Compare it in constant time and answer with `binary`.
  Reject other clients before upgrading. Other apps can reach the port, and a WebSocket does not follow the same-origin
  rule, so also require the page's exact `Origin`. **Trap:** Network.framework reports a connection as `ready`, and delivers its data, even
  after the handshake was rejected. Only `selectedSubprotocol` tells the two apart. `test:native` covers this.
- **D-T4** Never log the token or put it in a URL.
- **D-T5 Hostile input.** Treat everything the web process sends as untrusted: check lengths before allocating, cap message
  sizes per protocol, and close the connection on the first violation.
- **D-T6 No blocking.** File and socket work never runs on the app's main thread, and one service cannot hold up another.
- **D-T7 Suspension.** iPadOS may close sockets while the app is suspended. On return, listen again on the **same** ports.
  QEMU reconnects by itself (`reconnect-delay` for NBD, `reconnect-ms` for the others). Unanswered disk requests must be
  retried, not failed. If the ports are gone, end the session with a clear message.
- **D-T9 Slow replies.** Log every disk request that takes the server longer than 1 s, and every one the page has waited on for longer than 1 s, so that a
  stall can be traced to one side. A PC boot loader gives up after about 3.5 s; [spike S2](../../spikes/s2-socket-devices/README.md#problems-found) saw this once
  without finding the source. Suspending the app while a boot loader runs will have the same effect: offer to restart the VM.
- **D-T8 Order of closing.** On Stop: discard the web view, wait for running disk writes, flush, then close the files.

## What the engine must provide

Found by the spike. The first two are needed; without them no connection opens at all. See [01-engine](01-engine.md#our-patches).

| Problem | Fix |
|---|---|
| Emscripten's `getaddrinfo` fails when `AI_ADDRCONFIG` is set, and QEMU always sets it | P6 |
| In 64-bit builds it also writes the host name, a JavaScript string, where a pointer belongs, and throws | P6 |
| SOCKFS does not wake a waiting `poll` when data arrives | `wakeSocketPolls` in `web/controller.js`. Without it the control connection hangs after the greeting: QMP has a thread of its own, which sleeps until woken. The main loop has timers, which is why ping hardly showed it |
| Coroutines pile up until the heap is full after some 70 disk reads | P7 |

## Open questions

- All bytes pass through the page's main thread. How much does terminal output slow down disk and network, and vice versa?
- Do WebSockets survive a short suspension on an iPad?
- SOCKFS keeps received data without a limit. NBD limits itself, since QEMU asks for each block. The network does not, see [N7](07-network.md#requirements).
