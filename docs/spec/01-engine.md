# Engine: QEMU as wasm

## Source and build

| Item | Pin |
|---|---|
| QEMU | tag `patchew/cover.1769407033.git.ktokunaga.mail@gmail.com` in `github.com/patchew-project/qemu`, commit `0c1260ac95d5e345e9b97ea261f212fb532bf638` (10.2.50 + 33 patches) |
| Toolchain image | `tests/docker/dockerfiles/emsdk-wasm-cross.docker` from that commit: emsdk 4.0.23, GLib 2.84.0, zlib 1.3.1, libffi 3.5.2, Pixman 0.44.2 |
| Guest and terminal glue | `ktock/qemu-wasm-sample` at `90d2ff5d27f5e8d7fa5b0ae702b75acbfee36d2f`: Linux 6.1, BusyBox 1.36.1, xterm-pty 0.10.1 |

Requirements:

- **E1** `engine/build.sh` goes from a clean checkout to artifacts in one command, in Docker.
- **E2** Our changes live as patch files in `engine/patches/`, applied to the pinned commit. No vendored QEMU tree. Changes to
  Emscripten go into `engine/toolchain.sed` and are listed here too.
- **E3** Output is `web/engine/`: `qemu-system-x86_64.{js,wasm}`, `kernel.img`, `rootfs.bin`, `firmware/` and `manifest.json`
  with source pins, patch hashes, file sizes and SHA-256s. `web/controller.js` loads the files listed there.
- **E4** Strip debug info and package only the firmware that is needed, not all of `pc-bios`. Booting from a disk or CD
  needs nothing extra: the spike did it with the current three files, giving the network card an empty `romfile=`.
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

Counters and instances belong to one thread, so each extra vCPU would compile its own copies. This is one reason for the single vCPU.

## Our patches

| | What | State |
|---|---|---|
| P1 | Run-time JIT settings: on/off, threshold, instance limit from 2 to 12,000. Off guarantees that no module is created | Built |
| P2 | Counters in shared memory, read by the page without stopping QEMU | Built |
| P3 | If creating a module fails, count it, log the first one and stay on TCI for another threshold's worth of runs | Built; the failure path is untested |
| P4 | Keep JS garbage small: 384 MiB heap instead of 2 GiB, and regular large untouched allocations that make a collection due. See [spike S1](../../spikes/s1-shared-memory-gc/README.md) | Built |
| P4b | The same collection trick on the page's main thread, in `web/controller.js`. That thread carries all terminal and socket traffic | Built |
| P4c | The same trick inside the interpreter loop. Each helper call there goes through JS and leaves garbage | Built, `0004` |
| P5 | An evicted TB starts counting from zero. Otherwise blocks keep pushing each other out: 2.9 million modules in one benchmark | Built |
| P6 | Working `getaddrinfo` | Built, in `engine/toolchain.sed` |
| P7 | No coroutine pool | Built, in `engine/compile.sh` |
| P11 | Thread stacks of 512 KiB instead of 64 KiB. QEMU's network receive function alone needs 68 KiB, and an overflow silently overwrites the thread's variables | Built, `0005` |
| P12 | Emscripten's `recvmsg` wrote every buffer after the first to the wrong address. Large disk reads overwrote guest memory and returned old data | Built, `engine/toolchain.sed` |
| P13 | Emscripten's clock went back by 20 µs now and then in WebKit. Linux took that for a wrapped HPET counter and jumped 43 s ahead | Built, `engine/toolchain.sed` |
| P8 | Heap size chosen at start | Built; 512 and 1024 MiB guests experimental |

**P6.** Emscripten implements `getaddrinfo` in JavaScript. It refuses the flag `AI_ADDRCONFIG`, which QEMU always sets,
and in 64-bit builds it writes the host name, a string, into the pointer field `ai_canonname`, which throws. The build
patches both in the toolchain. Report them upstream.

**P7.** Configure with `--disable-coroutine-pool`. Each coroutine takes 2 MiB on wasm: 1 MiB of stack and 1 MiB for
Asyncify. QEMU keeps finished ones in a pool per thread, up to 256 each. The likely reason they pile up is that disk
requests start on one thread and finish on another, so the pool that fills is never the one that is used. The heap ran out after 68 reads,
and after 219 with twice the heap. Without the pool, Alpine did 12,003 reads in the normal heap.

**P8.** During packaging, `engine/memory.mjs` widens the maximum of the shared memory import
from 384 to 1280 MiB before the manifest hashes the module. The controller supplies `INITIAL_MEMORY`
at startup. Emscripten creates a fixed-size shared memory at the selected size. There is no runtime growth.

| Guest RAM (MiB) | Wasm heap (MiB) |
|---:|---:|
| 64–192 | 384 |
| 256 | 512 |
| 512 | 768 |
| 1024 | 1280 |

**Counters** (P2), all increasing except `live_instances`: `tb_exec_tci`, `tb_exec_wasm`, `modules_compiled`,
`module_bytes`, `compile_ns`, `compile_failures`, `instances_evicted`, `instances_collected`, `live_instances`. `tb_exec_*` count
dispatcher entries, not guest instructions. One interpreter entry can run many blocks, while a compiled entry runs one,
possibly looping. Do not compute speed-up from them.

## Memory budget

**Target: web process under 1,000 MiB† on the iPad**, for the bundled guest and for Alpine. The proof of concept aimed for 700 MiB
and reached 934. Confirm the new figure by measuring where iPadOS ends the process. A WebKit engineer mentions
about 1.5 GB for iPhones; the limit on iPads is unknown.

Inside the default 384 MiB heap:

| Use | Size |
|---|---|
| Guest RAM | 64-192 MiB |
| TB cache | 64 MiB |
| Bundled guest's files, held in memory | 12 MiB |
| QEMU, stacks, Asyncify stacks | the rest |

| Mac, 384 MiB heap, no coroutine pool | Live module limit | At the end | Peak | Login prompt |
|---|---:|---:|---:|---:|
| Bundled guest, 128 MiB, after a ping | 12,000 (1,672 used) | 882 MB | 1,117 MB | not recorded |
| Alpine, 192 MiB | 12,000 | 2,220 MB | 2,348 MB | 230 s |
| Alpine, 192 MiB | 3,000 | 988 MB | 1,069 MB | 302 s |
| Alpine, 192 MiB, same settings again | 3,000 | 1,426 MB | 2,139 MB | 294 s |

**The module limit does not explain the memory.** Alpine was booted three more times with each limit, sampled every 5 s:

| Limit | Peak per run | At the end |
|---:|---|---|
| 3,000 | 2,389, 1,789, 1,437 MB | 2,340, 1,120, 1,227 MB |
| 12,000 | 1,689, 2,116 MB; the third run hung | 989, 2,053 MB |

The lower limit only makes booting slower: 279-293 s against 207-219 s.

**Garbage on the page's main thread did.** With P4b, five Alpine boots at a limit of 12,000 peaked at 1,032-1,111 MB and ended at 843-987 MB, without
booting slower.

**With the JIT off, the interpreter left garbage too.** In 3 of 9 runs with P4b alone, the bundled guest ended above 1,400 MB; the jump came in the
first two seconds. With P4c, 13 boots ended at 1,117-1,190 MB and peaked at 1,514-1,593 MB. Keep the check out of the loop's own function: placed inside it,
it made booting 12% slower.

**Where this leaves the Mac figures**, bundled guest after boot: about 740-900 MB with the JIT, peak 1,000-1,110 MB in the first seconds. The peak is the next
thing to reduce, if the iPad needs it.

**On the iPad** (Air 13-inch M3, iPadOS 27.2.1, Debug build, 2026-12-28; Activity Monitor through `xctrace`, web process):

| Guest | Peak | At the end | Length |
|---|---:|---:|---:|
| Arch ISO, 1,024 MiB RAM | 1,436 MiB | 1,278 MiB | 400 s |
| Alpine Standard ISO, 1,024 MiB RAM | 1,081 MiB | 919 MiB | 161 s, until its kernel crashed |

iPadOS ended neither, so its limit is above 1,436 MiB. The bundled guest and long runs (T12) are not measured yet.

## Default command line

The bundled guest, without devices:

```
qemu-system-x86_64 -M pc -nographic -vga none -nic none -smp 1 -m 128M -accel tcg,tb-size=64
  -L /firmware -kernel /kernel.img -drive if=virtio,format=raw,file=/rootfs.bin
  -append "console=ttyS0 root=/dev/vda rw loglevel=7 panic=-1" -no-reboot
```

[Storage](06-storage.md), [network](07-network.md) and [transport](05-device-transport.md) add their arguments. A VM that boots from disk
leaves out `-kernel`, `-append` and the built-in drive.

## Changes to the bundled guest

- Mount points and an init step for shared folders ([F6](08-file-sharing.md#requirements)), and DHCP on `eth0` if a card is present.
- ACPI in the kernel, so that it can shut down cleanly ([L7](09-vm-library.md#managing-vms)).

The kernel already has virtio-net, 9P over TCP and ext4 built in.

## Tuning candidates

| If measurements show | Try |
|---|---|
| Time goes to dispatching (high `tb_exec_wasm` rate) | **Compile connected blocks into one module** with direct jumps. Likely the largest gain, and the hardest |
| High `compile_ns` | Same: fewer modules for the same code |
| Frequent evictions, as in Alpine's boot | Fewer, larger modules; evict by use instead of age |
| Slow warm-up | Another threshold; compile asynchronously while TCI continues |
| Slow memory access | Improve the inline TLB path |
| Asyncify bloat, or the six functions over 40 KB cost memory | JSPI-based coroutines (iPadOS 27 or later) |
