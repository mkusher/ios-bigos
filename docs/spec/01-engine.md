# Engine: QEMU as wasm

## Source and build

| Item | Pin |
|---|---|
| QEMU | tag `patchew/cover.1769407033.git.ktokunaga.mail@gmail.com` in `github.com/patchew-project/qemu`, commit `0c1260ac95d5e345e9b97ea261f212fb532bf638` (10.2.50 + 33 patches) |
| Toolchain image | `tests/docker/dockerfiles/emsdk-wasm-cross.docker` from that commit: emsdk 4.0.23, GLib 2.84.0, zlib 1.3.1, libffi 3.5.2, Pixman 0.44.2 |
| Guest and terminal glue | `ktock/qemu-wasm-sample` at `90d2ff5d27f5e8d7fa5b0ae702b75acbfee36d2f`: Linux 6.1, BusyBox 1.36.1, xterm-pty 0.10.1 |

```sh
emconfigure /qemu/configure --cpu=wasm64 --enable-wasm64-32bit-address-limit \
    --static --disable-tools --target-list=x86_64-softmmu
emmake make -j"$(nproc)"
```

Requirements:

- **E1** `engine/build.sh` goes from a clean checkout to artifacts in one command, in Docker.
- **E2** Our changes live as patch files in `engine/patches/`, applied to the pinned commit. No vendored QEMU tree.
- **E3** Output is `web/engine/`: `qemu-system-x86_64.{js,wasm}`, `kernel.img`, `rootfs.bin`, `firmware/`
  and `manifest.json` with source pins, patch hashes, file sizes and SHA-256s. `web/controller.js` loads
  the guest files listed in the manifest and imports the engine. Preserve these relative paths in M2.
- **E4** Strip debug info and package only the firmware the guest needs, not all of `pc-bios`.
- **E5** `web/licenses/` holds license texts and copyright notices for the bundle, taken from the sources that were
  built. `tools/licenses.txt` lists the required files. See [LICENSES.md](../../LICENSES.md).

## How the JIT works

As implemented in `tcg/wasm64.c`:

1. TCG turns a guest block into both TCI bytecode and a complete wasm module, stored in the TB.
2. The block runs on the TCI interpreter while a per-thread counter climbs.
3. At **1,500** executions, the vCPU worker synchronously creates a `WebAssembly.Module` and `Instance`. The module
   imports QEMU's memory and the C helpers it calls.
4. The exported `start` function goes into QEMU's function table. Later runs call it directly.
   A compiled block can loop back to itself, but **a jump to any other block returns to the C dispatcher**, which
   looks up the next one. The interpreter, by contrast, moves between cold blocks without leaving its loop.
5. At **12,000** live instances, the oldest half are dropped. New blocks stay interpreted until
   `FinalizationRegistry` reports the dropped ones as collected.

Synchronous compilation runs in a worker. On iPadOS 27.2.1, the [M0 loopback probe](../../spikes/m0-ios/README.md)
measured 26.8–30.0 µs per synthetic 340-byte module for synchronous compilation and instantiation.
Keep 12,000 as the initial cap. M0 reached that count and separately observed collection of 3,000
dropped instances. M2 must still exercise the backend's eviction policy under sustained guest load.

Counters and instances belong to one thread, so each extra vCPU would compile its own copies. This is one reason
the POC uses a single vCPU.

## Our patches

- **P1 Run-time settings.** Replace the constants `INSTANTIATE_NUM` and `MAX_INSTANCES` with values read once at
  start. Defaults stay 1,500 and 12,000. `jit: false` must guarantee that no TB module is ever created. The threshold is checked in the
  dispatcher and in the interpreter's `goto_tb` and `goto_ptr`, all through `inc_counter()`, so disable it there.
- **P2 Counters.** A struct in shared memory, updated by the vCPU thread and readable from the page without
  stopping QEMU:

```c
struct BigosJitStats {          /* all fields only increase, except live_instances */
    uint64_t tb_exec_tci;       /* dispatcher entries that ran on TCI */
    uint64_t tb_exec_wasm;      /* dispatcher entries that ran a wasm instance */
    uint64_t modules_compiled;
    uint64_t module_bytes;
    uint64_t compile_ns;        /* synchronous compile + instantiate time */
    uint64_t compile_failures;
    uint64_t instances_evicted;
    uint64_t instances_collected;
    uint64_t live_instances;
};
```

  `tb_exec_*` count dispatcher entries, not guest instructions. One interpreter entry can run many blocks, while a
  compiled entry runs one block, possibly looping. Do not compute speed-up from them.
- **P3 Compile failure.** If creating a module throws, log the first failure, count it, and run that TB on TCI. It is
  retried after another threshold's worth of executions, since the cause may be a temporary memory shortage.
- **P4 JS garbage.** WebKit counts the shared wasm memory into every worker's JS heap, so garbage collection starts far
  too late. With upstream's 2 GiB heap, the content process passed 8 GB on macOS and was killed. P4 shrinks the heap to
  384 MiB and has the vCPU and main-loop threads regularly allocate a large, untouched `ArrayBuffer`, which makes a
  collection due at almost no cost. See [spike S1](../../spikes/s1-shared-memory-gc/README.md).
- **P5 Eviction.** An evicted TB restarts its counter at zero. Upstream recompiles it on its next run, so once more TBs
  have ever been hot than fit under the cap, they keep pushing each other out. On macOS that meant 2.9 million modules
  and a process-start benchmark slowing from 10 s to 93 s. `tests/eviction-boot.spec.mjs` guards against it.

## Memory budget

Starting estimates. Check the heap breakdown in M1 and measure the full WebContent process in M2:

| Use | Size |
|---|---|
| Guest RAM (`-m`) | 128 MiB |
| TB cache (`-accel tcg,tb-size=`) | 64 MiB |
| Packaged files, held in memory | ≤ 40 MiB |
| QEMU heap, stacks, Asyncify stacks | ≤ 150 MiB |
| WebKit's compiled code and instances | **unknown**, measure |

Target: whole content process under **700 MiB**. **Not met on macOS yet** (Playwright WebKit, 16 GB Mac, JIT on, with
P4): about 900 MiB after the self-check, with peaks up to 1.4 GiB. The garbage collector's limits depend on the
device's RAM, so measure again on devices.

M0 allocated and wrote the entire 2 GiB upstream heap size on one iPad in a dedicated stress run.
This is a lower bound on writable memory in that run. It does not set the VM budget.
The [web build patch](../../engine/patches/0002-wasm-keep-js-heaps-small.patch) requests a fixed
384 MiB heap. Verify the actual build against its manifest before integration. Guest RAM and the TB
cache share this heap; measure remaining headroom at boot and under load before raising either limit.

## Default command line

```
qemu-system-x86_64 -M pc -nographic -vga none -nic none -smp 1 -m 128M -accel tcg,tb-size=64
  -L /firmware -kernel /kernel.img -drive if=virtio,format=raw,file=/rootfs.bin
  -append "console=ttyS0 root=/dev/vda rw loglevel=7 panic=-1" -no-reboot
```

## M4 candidates

Do these only where M3 data points to them:

| If M3 shows | Try |
|---|---|
| High `tb_exec_wasm` rate, so time goes to dispatching | **Compile connected blocks into one module** with direct jumps. Likely the largest gain, and the hardest |
| High `compile_ns` | Same: fewer modules for the same code |
| Frequent evictions | Fewer, larger modules; evict by use instead of age |
| Slow warm-up | Lower threshold; compile asynchronously while TCI continues |
| Slow memory access | Improve the inline TLB path |
| Asyncify bloat | JSPI-based coroutines (iOS 27+) |

## Review — 2026-12-27

The pinned backend and patch-based build give M1 a reproducible starting point. Resolve these issues
before relying on the counters or performance results:

- **P1 — Separate capacity from the runtime limit.** The [pinned backend](https://github.com/patchew-project/qemu/blob/0c1260ac95d5e345e9b97ea261f212fb532bf638/tcg/wasm64.c#L695-L742)
  uses `MAX_INSTANCES` to size a thread-local circular buffer. Keep its capacity fixed at 12,000 plus
  the sentinel slot and apply the configured limit to admission. A limit of one evicts zero entries
  because the backend rounds half the count down. Test the smallest and largest accepted limits.
- **P2 — Detect stalled compilation.** Finalization callbacks have no delivery deadline. Count instances
  awaiting collection, compilation attempts deferred by the cap and elapsed time at the cap. Define
  `live_instances` as either callable instances or all instances charged to the budget. If callbacks
  stall, continue on TCI, report degraded operation and resume compilation when capacity returns.
- **P2 — Publish consistent snapshots.** Keep hot counters local to the vCPU and periodically publish a
  snapshot with an atomic synchronization protocol. Document field offsets, alignment, units and reset
  behavior. Test concurrent reads while counters cross the 32-bit boundary.
- **P3 — Exercise failure recovery.** Force one module creation to fail. Verify the block continues on
  TCI without repeated compilation attempts and other hot blocks still compile and execute.

**Memory:** The listed allocations total up to 382 MiB, leaving 318 MiB of the 700 MiB target for WebKit,
workers, temporary asset copies and compilation peaks. Verify which allocations share the fixed heap.
Measure peak and steady-state physical footprint separately from the virtual reservation.
