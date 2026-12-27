# S0: can WKWebView host a wasm JIT?

Answers the host questions the architecture depends on, using hand-made modules the size of a small QEMU
translation block (TB). No QEMU involved. Run with `./run.sh` (Command Line Tools are enough).

## Results: macOS 27.0.1, Apple M4, 2026-12-26

| Question | `http://127.0.0.1` | `bigos://` custom scheme |
|---|---|---|
| `crossOriginIsolated` | true | true |
| `SharedArrayBuffer` global | present | **missing** |
| Shared wasm memory visible across workers | yes | yes |
| 2 GiB shared memory can be created | yes | yes |
| JSPI | yes | yes |
| Memory64 | **no** | **no** |
| 12,000 live instances sharing one memory | yes | yes |
| Compile + instantiate, 340-byte module | 33-35 µs | 33-34 µs |
| JS to wasm call across 12,000 distinct TBs | ~296 ns | ~293 ns |
| Hot TB throughput | ~2.2 G i64 ops/s | ~2.2 G i64 ops/s |
| 3,000 dropped instances reported by `FinalizationRegistry` | all, 0.1-1.2 s | all, 0.1-1.4 s |

## Reading the results

- `crossOriginIsolated` alone is not a safe check: it is true on the custom scheme, where the
  `SharedArrayBuffer` global does not exist. Check for the global too.
- Instance creation did not slow down as the count rose to 12,000.
- The compile figure is the cost of the synchronous call. JSC starts in an interpreter and optimises later on
  other threads, so that later work is not included.

## What this does not show

- **Anything about iOS devices.** Memory limits, thermals and CPU speed differ. Milestone M0 repeats this there.
- **Real TB behaviour.** Real TBs call helpers, do TLB lookups and are often short-lived.
