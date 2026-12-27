# S2: disks and network over loopback WebSockets

**Finding:** QEMU's own NBD and `stream` network clients work in the wasm build. Emscripten carries their TCP connections
over WebSockets, so the app can provide disks and networking by serving standard protocols. A stock Alpine 3.25.1 ISO
boots to a login prompt this way, with a working network card and 9P client modules. The design built on this is in
[05-device-transport](../../docs/spec/05-device-transport.md).

```sh
node spikes/s2-socket-devices/run.mjs net              # ping a fake gateway from the bundled guest
node spikes/s2-socket-devices/run.mjs disk FILE.iso    # boot Alpine "virt" from an NBD disk
```

`run.mjs` holds a minimal read-only NBD server and a gateway that answers only ARP and ping. It runs the real page and engine in
Playwright WebKit with other QEMU arguments. Options are listed at the top of the file.

## Results: Mac with M4 and 16 GB, 2026-12-27, one run each

| | |
|---|---|
| Ping, bundled guest | 10 of 10 replies, 19 ms on average (guest clock: 10 ms steps) |
| Ping without the poll fix | 10 of 10, 24 ms on average. No clear difference |
| Alpine: boot menu | 1.2 s |
| Alpine: login prompt | 230 s, 11,745 disk reads, 53 MB |
| Alpine: reading 32 MB from the CD | 1.8 s, 18 MB/s |
| Alpine: `modprobe 9p 9pnet_fd virtio_net` | works |

## Problems found

1. **No connection opens at all** with the original engine. Emscripten's `getaddrinfo` refuses a flag that QEMU always sets,
   and in 64-bit builds it stores a string as a pointer. Fixed in the engine as P6.
2. **The 384 MiB heap runs out while booting from CD**, after 68 reads, even with 128 MiB of guest RAM. With a 768 MiB heap it
   took 219 reads. Pooled coroutines take 2 MiB each. Building with `--disable-coroutine-pool` (P7) solved it.
3. **Alpine's kernel does not use the serial port** unless told so at the boot prompt.
4. **Text sent in one burst is cut off** in the boot loader: the emulated UART buffers 16 bytes. One character every 50 ms works.

5. **A late disk reply breaks the boot loader.** One of six repeated boots hung with `EDD: Error 0c00 reading sector 28843`. It did not come back in
   30 more boots, but delaying one reply on purpose gives the same error:

   | Reply to read 6,000 | Result |
   |---|---|
   | 1 or 3 s late | Boots |
   | 6, 10 or 40 s late | `Error 0c00` after about 3.5 s (6 s case), kernel not loaded |
   | I/O error at once | Boots; the read is repeated |

   So the original hang was most likely a stalled reply. **What stalled it is not known.** The Mac was also in use by other sessions.

6. **A throttled host can break the boot.** In six boots alternating between T6 and the version before it, the third of each failed. Both took 8 s
   to the boot prompt instead of 1.3 s. T6's kernel panicked with `IO-APIC + timer doesn't work!`; the older version printed nothing within the
   7 minute limit, which may have been too short at that speed. Slow emulation failing the kernel's timer check is the likely reason for the
   panic, not shown yet (T22 in [tasks](../../docs/tasks.md)).

   macOS was found running all test processes at background priority shortly afterwards (`ps -o pri` shows 4), about five times slower
   than normal. A game was open; whether it was the trigger is not known. Check the priority before comparing timings.

## Memory

| Mac, 384 MiB heap, no coroutine pool | Live module limit | At the end | Peak | Login prompt |
|---|---:|---:|---:|---:|
| Bundled guest, 128 MiB, after a ping | 12,000 (1,672 used) | 882 MB | 1,117 MB | not recorded |
| Alpine, 192 MiB | 12,000 | 2,220 MB | 2,348 MB | 230 s |
| Alpine, 192 MiB | 3,000 | 988 MB | 1,069 MB | 302 s |
| Alpine, 192 MiB, same settings again | 3,000 | 1,426 MB | 2,139 MB | 294 s |

Runs with the same settings differ by a factor of two. Five more runs with memory sampling, in the
[engine spec](../../docs/spec/01-engine.md#memory-budget), show that the module limit is not the cause.

## Not tested

Writing to disks, reconnecting, suspension, throughput of real network traffic, and anything on an iPad.
