# M0: physical iPad WebKit probe

2026-12-27 · iPad Air 13-inch (M3), iPadOS 27.2.1 (24B156), Xcode 27.3, Release.
One run per test, launched via `devicectl --console` using the shared [S0 probe](../s0-webkit-host/README.md).

| Measurement | HTTP loopback | `bigos://` |
|---|---:|---:|
| Cross-origin isolated | yes | yes |
| `SharedArrayBuffer` global | present | absent |
| Worker write visible to page | yes | yes |
| 2 GiB fixed shared wasm allocation | yes | yes |
| JSPI / Memory64 | yes / no | yes / no |
| Live instances reached | 12,000 | 12,000 |
| Synchronous compile + instantiate, 340 bytes (batch means) | 26.8–30.0 µs | 28.0–34.7 µs |
| JS → wasm call (1.2 million calls) | 317.3 ns | 392.5 ns |
| Synthetic hot loop (six samples) | 2.48–2.70 Gop/s | 2.13–2.74 Gop/s |
| All 3,000 instances finalized, idle / small objects / big buffers | 178 / 1111 / 126 ms | 153 / 925 / 87 ms |

Both idle plain-object controls had zero callbacks in 10 seconds. Finalization timing is not guaranteed.
The instance tests do not establish sustained QEMU eviction behavior.

## Additional loopback runs

In the Probe scheme, launch with one argument at a time (no arguments runs the table above):

- `--resume`: after `readyToBackground`, switch to Settings for at least 60 seconds, then return.
  The original page reported 61,414 ms hidden and successfully loaded a new worker that wrote shared memory.
- `--write`: fills a 2 GiB shared wasm heap with pseudorandom words, reporting every 64 MiB.
  Reached 2,048 MiB without WebContent termination. This test can cause memory pressure. It ran separately
  from the instance benchmark and does not establish a safe VM budget or the device's termination threshold.

Loopback worked with `NSAllowsLocalNetworking`. The console cannot confirm whether a permission prompt
appeared. Continue with loopback and wasm32 on this device. iPhone behavior and real guest performance remain open.
