# Proof of concept: results

Closed on 2026-12-27. The question was whether QEMU with run-time wasm modules is fast and stable enough on a real
device to build a product on. **Decision: go, for iPad.** The owner accepted the iPad results below without completing
the original M1-M3 checklists. This file is the record; current requirements live in [the specs](spec/00-overview.md).

## What the decision rests on

| Question | Evidence | Verdict |
|---|---|---|
| Does WebKit offer what the engine needs? | M0 probe on an iPad Air 13-inch (M3) | Yes |
| Is execution correct? | Self-check matches independent references with the JIT on and off, on macOS and iPad | Yes, for what it covers |
| Is the JIT worth it? | 37× `sha256sum`, 24× `gzip`, 2.4× boot on the iPad. The targets were 5×, 2× and "no more than 10% slower" | Yes, preliminary |
| Does the JIT survive eviction? | 50,000 modules evicted and collected with a lowered cap, no lasting slowdown (macOS) | Yes on macOS |
| Does it fit in memory? | 934 MiB peak on the iPad against a 700 MiB target | **No**, carried over |
| Is it stable? | Four recorded iPad JIT runs passed. One more launch ended early, cause unknown. No long run | **Open**, carried over |

## Carried over

These became requirements or checks in [verification](spec/04-verification.md):

- 10 minutes under load on the iPad, with memory recorded.
- The unexplained early exit.
- Six engine functions over 40 KB, the largest 502 KB. WebKit's optimising compiler can use a lot of memory on them.
- Stop, keyboard, background and foreground on the iPad.

## Dropped

| Item | Why |
|---|---|
| iPhone support and testing | iPad is the only target. The app target still allows iPhone until phase A |
| Booting in Node | It would only have helped to debug the toolchain. The WebKit tests cover the engine |
| Full M3 protocol and UTM SE comparison | The early margin is far above the threshold |
| Custom scheme (`bigos://`) | Loopback works and exposes `SharedArrayBuffer` |

## M0: WebKit probe

Physical iPad Air 13-inch (M3), iPadOS 27.2.1 (24B156), Xcode 27.3, Release, one run per test. The
[run record](../spikes/m0-ios/README.md) has the full table and how to repeat it.

| Measurement, HTTP loopback | Result |
|---|---:|
| Cross-origin isolated, `SharedArrayBuffer`, shared worker writes | yes |
| Shared heap allocated and written | 2 GiB |
| JSPI / Memory64 | yes / no |
| Concurrent live instances | 12,000 |
| Synchronous compile + instantiate, 340-byte module | 26.8-30.0 µs |
| JS → wasm call | 317.3 ns |
| All 3,000 dropped instances collected | 126-1,111 ms |

After 61 s hidden, the same page could load a new worker and see its shared-memory write.

## macOS baseline

Playwright WebKit 27.2, Apple M4, 16 GB, patches 0001-0003. `npm run bench`, median of 3 after one discarded run.

| Workload | Interpreter | JIT | Speed-up |
|---|---:|---:|---:|
| Boot to shell prompt | 18.5 s | 8.4 s | 2.2× |
| `sha256sum`, 16 MiB | 23.5 s | 1.07 s | 21.9× |
| `gzip` + `gunzip`, 2 MiB | 76.7 s | 4.53 s | 16.9× |
| Start 500 processes | 53.9 s | 10.8 s | 5.0× |

After the self-check, the content process used 967 MiB with the JIT (peak 1,088) and 1,202 MiB without (peak 1,489).

## First iPad run

iPad Air 13-inch (M3), iPadOS 27.2.1, Debug build, on USB power, `npm run test:app`. JIT boot is the median of 4 runs;
other JIT figures are medians of 6 samples from 2 runs, each after one discarded sample. The interpreter ran once, with
nothing discarded.

| Workload | Interpreter | JIT | Speed-up |
|---|---:|---:|---:|
| Boot to shell prompt | 27.5 s | 11.7 s | 2.4× |
| `sha256sum`, 16 MiB | 43.9 s | 1.18 s | 37× |
| `gzip` + `gunzip`, 2 MiB | 115 s | 4.81 s | 24× |
| Start 500 processes | 74.2 s | 15.4 s | 4.8× |

- Guest hashes were correct in both modes, with no compile failures. Each full JIT run evicted and collected 12,000 modules.
- Content process with the JIT during boot and self-check: mostly 650-800 MiB, 934 MiB peak in 1-second samples. Not
  measured during the benchmarks or with the JIT off.
- One JIT launch ended before printing any test output. The next three passed.
- Input went through the bridge. The on-screen keyboard, key row, Stop and background recovery were not tested.

## iPhone 13 mini

Follow-up on 2026-12-28 after the iPad proof of concept. Physical iPhone 13 mini, iOS 27.2.1,
Debug build, bundled Linux 6.1.0 with 128 MiB guest RAM. One quick run per mode.

| Workload | Interpreter | JIT | Speed-up |
|---|---:|---:|---:|
| Boot to shell prompt | 53.4 s | 19.6 s | 2.7× |
| Boot + self-check | 451.6 s | 53.2 s | 8.5× |

Both modes produced identical self-check output. The quick runs skipped the separate hashing,
compression and process benchmarks. See the [device results](../results/installer-boots-2026-12-28.md#bundled-linux-on-iphone).
