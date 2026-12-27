# Verification

Pass marks are proposals for review, not predictions. Performance and memory results count only from a **physical
device**: the Simulator uses the Mac's CPU and does not enforce iOS memory limits.

## M0: host probe on a device

**GO for M1 — 2026-12-27.** Physical iPad Air 13-inch (M3), iPadOS 27.2.1 (24B156), Xcode 27.3,
Release. One run per test. See the [M0 run record](../../spikes/m0-ios/README.md) for reproduction details.

| Synthetic WKWebView measurement | HTTP loopback | `bigos://` |
|---|---:|---:|
| Cross-origin isolated / `SharedArrayBuffer` global | yes / yes | yes / no |
| Worker write visible to the page | yes | yes |
| Shared heap allocated | 2 GiB | 2 GiB |
| JSPI / Memory64 | yes / no | yes / no |
| Concurrent live instances reached | 12,000 | 12,000 |
| Synchronous compile + instantiate, 340-byte module (range of batch means) | 26.8–30.0 µs | 28.0–34.7 µs |
| JS → wasm call (mean over 1.2 million calls) | 317.3 ns | 392.5 ns |
| Hot loop, six samples (billion i64 operations/s) | 2.48–2.70 | 2.13–2.74 |
| All 3,000 instance callbacks, idle / small objects / big buffers (ms) | 178 / 1,111 / 126 | 153 / 925 / 87 |

Separate loopback checks:

- [x] Wrote 2,048 MiB without WebContent termination. The test stopped at the heap boundary;
  the termination threshold remains unknown. The instance benchmark ran separately.
- [x] After 61,414 ms hidden, the same page loaded a new worker and observed its shared-memory write.
- [x] Loopback requests succeeded with `NSAllowsLocalNetworking`.
- [ ] Visually verify that first launch shows no local-network prompt. Console output cannot establish this.

The idle plain-object controls received zero callbacks in 10 seconds on both origins. Keep sustained
eviction testing in M2. These timings cannot predict guest throughput or establish the M3 speedup.
Repeat M0 on iPhone before accepting M2. If the heap or instance cap fails there, record the largest
working configuration. **No-go for a device:** shared memory fails on both origins.

## M1: engine build

**Current prerequisite for native implementation.** Record the results below for the same web bundle.
`npm test` runs the [Playwright WebKit boot tests](../../tests/boot.spec.mjs). Record Node and desktop
Safari separately; the Playwright run alone does not cover them.

- [ ] `engine/build.sh` works from a clean checkout
- [ ] Guest reaches a shell in Node, with JIT on and off
- [ ] Same in desktop Safari, with `modulesCompiled` > 0 when on and exactly 0 when off
- [ ] Guest self-check (below) gives identical output in both modes
- [ ] List the 20 largest wasm functions; investigate any over 40 KB
- [ ] Verify `web/engine/manifest.json` against the current patches and generated files. Save it with
  boot logs, self-check output and JIT counters for both modes. Confirm zero compilation failures.

### macOS baseline, 2026-12-27

Playwright WebKit 27.2, Apple M4, 16 GB, patches 0001-0003. `npm run bench`, median of 3 after one discarded run.
Compare device results with this; it does not count towards the M3 decision.

| Workload | Interpreter | JIT | Speed-up |
|---|---:|---:|---:|
| Boot to shell prompt | 18.5 s | 8.4 s | 2.2× |
| `sha256sum`, 16 MiB | 23.5 s | 1.07 s | 21.9× |
| `gzip` + `gunzip`, 2 MiB | 76.7 s | 4.53 s | 16.9× |
| Start 500 processes | 53.9 s | 10.8 s | 5.0× |

After the self-check, the content process used 967 MiB with the JIT (peak 1,088) and 1,202 MiB without (peak 1,489).
Both modes gave identical, correct self-check results, and no module failed to compile.

**No-go:** results differ between modes and the cause cannot be found.

## M2: guest boots in the app

The [native host](02-host-app.md) was started before the M1 checklist was finished, at the user's request.
Package the verified bundle unchanged.

- [ ] Repeat M0 on iPhone and close the first-launch permission check on both device types
- [ ] Shell prompt on an iPhone and an iPad; typing works
- [ ] Runs 10 minutes under load without the process being killed
- [ ] Peak content-process memory under 700 MiB (Xcode memory report or Instruments)
- [ ] Each H10 failure shows its message; killing the content process shows the H11 message

### First iPad run, 2026-12-27

iPad Air 13-inch (M3), iPadOS 27.2.1, Debug build, on USB power, `npm run test:app`. Preliminary: it does not follow
the M3 method below. JIT boot is the median of 4 runs; other JIT figures are medians of 6 samples from 2 runs, each
after one discarded sample. The interpreter ran once, with nothing discarded.

| Workload | Interpreter | JIT | Speed-up |
|---|---:|---:|---:|
| Boot to shell prompt | 27.5 s | 11.7 s | 2.4× |
| `sha256sum`, 16 MiB | 43.9 s | 1.18 s | 37× |
| `gzip` + `gunzip`, 2 MiB | 115 s | 4.81 s | 24× |
| Start 500 processes | 74.2 s | 15.4 s | 4.8× |

- Guest hashes were correct in both modes, with no compile failures. Each full JIT run evicted and collected 12,000 modules.
- Content process with the JIT during boot and self-check: mostly 650-800 MiB, 934 MiB peak in 1-second samples.
  Not measured during the benchmarks or with the JIT off. This misses the 700 MiB target.
- One JIT launch ended before printing any test output. The cause is unknown; the next three runs passed.
- Input went through the bridge. The on-screen keyboard, key row, Stop and background recovery are untested.

## M3: is the JIT worth it?

Run each workload 5 times per mode, after one discarded run, unplugged and not in Low Power Mode. Restart the app
between modes. Report median and range, plus device model and OS version.

| Workload | Exercises |
|---|---|
| Boot to shell prompt | Cold code, devices |
| `sha256sum` of a 16 MiB file in tmpfs | Hot integer loop, the JIT's best case |
| `gzip` then `gunzip` of the same file | Branches and memory access |
| Shell loop starting 500 processes | Page faults, new code, the JIT's worst case |

Time with the **page's** clock around markers printed by the guest, since the guest clock may drift.

| Result | Decision |
|---|---|
| `sha256sum` ≥ 5× **and** `gzip` ≥ 2× faster with JIT, and boot no more than 10% slower | **Go** |
| Some gain, but below those marks | M4, guided by the counters, then measure again |
| `gzip` < 1.2× faster and counters show no fixable cause | **Stop**, or reconsider the approach |

Also compare with UTM SE, a native interpreter-based QEMU app, running the same kernel and disk. If it is as fast, the
web approach has no performance advantage.

- [ ] Repeat `gzip` for 10 minutes and record the slowdown from heat

## Guest self-check

A script in the guest image prints one checksum per step: `sha256sum` and `md5sum` of generated data, a
compress/decompress round trip, 64-bit arithmetic in `awk` and shell, and a `sort` of 100,000 lines. Any difference
between JIT and interpreter output is a translation bug.

## Review — 2026-12-27

The workloads cover cold boot, hot loops and process creation. The following additions would make the
go/no-go decision reproducible. They are proposals for the next revision of the gates.

### M0 — Device limits

- Parameterize both heap allocation and wasm memory imports in `bench-worker.js` and `gc-worker.js`.
  Both currently require 2 GiB. Try 512, 768, 1024, 1536 and 2048 MiB. Record allocation success and
  writable memory separately, saving progress in the host so a content-process kill preserves the result.
- Set a minimum viable heap with the engine team. Record a device as blocked if no configuration can
  meet it. For the custom scheme, verify that Emscripten workers can start with the proposed shim.

### M1 — Correctness

- Generate deterministic inputs and expected checksums on a trusted native reference. Check both modes
  against them. Investigate mismatches for input, environment and harness differences before attributing
  them to translation. Confirm the JIT test actually executes compiled blocks.
- Add a compiled guest test for exact 64-bit arithmetic, shifts, sign extension, unaligned access,
  floating-point operations, indirect jumps and faults. BusyBox `awk` can lose integer precision.
- Exercise both instance-limit boundaries and inject a compilation failure to verify P3 recovery.

### M2 — Sustained operation

- Identify the WebContent process separately from the Swift app in the measurement tool. Record peak
  physical footprint during startup and compilation, steady-state footprint and residual memory after
  20 Start/Stop cycles. Record the tool and metric; a host-only reading cannot establish the 700 MiB gate.
- Drive at least five eviction cycles under guest load, lowering the cap for this test if necessary.
  After each eviction, verify collection frees capacity and fresh hot blocks compile. Record the longest
  stall and any fallback to TCI. Test foreground recovery with the original port unavailable.

### M3 — Timing and decision rules

- Alternate mode order across paired trials and record thermal state. Use fresh VMs for cold boot and
  report warmed workloads separately. Time boot from the page's `start()` entry to a unique shell-ready
  marker. Exclude command echo, input creation and result validation from timed workload intervals.
- Fix the 16 MiB input and its checksum, compression options and process-launch command. Verify that
  the shell loop starts external processes. Report per-workload counter deltas and validate every result.
- Define speedup as median TCI time divided by median JIT time. The current “some gain” and “Stop”
  rows overlap. Suggested order: reject invalid or unstable runs, apply Go, then Stop, then consider M4
  only for a measured bottleneck. Decide how UTM SE parity affects Go and set an M4 retest limit in advance.
