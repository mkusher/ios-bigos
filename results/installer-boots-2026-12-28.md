# Installer boot diagnostics, 2026-12-28

iPad Air 13-inch (M3), Bigos `96f958a` with the debug installer probe.
One virtual CPU, 1024 MiB RAM, JIT enabled. Each run attached the original ISO
read-only and a fresh 4 GiB sparse disk. No installation was attempted.

SHA-256 of both ISOs copied from the device matched the publishers:

- [Alpine Standard 3.25.1](https://dl-cdn.alpinelinux.org/alpine/v3.25/releases/x86_64/alpine-standard-3.25.1-x86_64.iso.sha256):
  `13057c3b790989a1a37a7543818545152a78d6eb7e90c8cbe7b48e98fc19fbc9`
- [Arch Linux 2025.11.01](https://archive.archlinux.org/iso/2025.11.01/sha256sums.txt):
  `3fde01031127fb49d3fb489dd92f8d1fc0a7fc4fdfff220936031a00a7673a2e`

## Alpine Standard

The default boot cleared the terminal after ISOLINUX `boot:`. The 35-second
observation alone cannot establish whether the guest hung. The ISO's
`boot/syslinux/syslinux.cfg` specifies `DEFAULT lts`, `quiet` and no `console=`.
The app's `virt` shortcut names the wrong kernel for this edition.

With `lts console=ttyS0,115200 loglevel=7` at `boot:`, the kernel appeared at
31 seconds and ran `/init` at 64 seconds. Linux reported 955036 KiB available.
At 147 seconds the guest logged its first kernel oops during `mkdir`:

```
BUG: kernel NULL pointer dereference, address: 0000000000000000
CPU: 0 UID: 0 PID: 1198 Comm: mkdir Not tainted 7.3.9-0-lts
mas_ascend+0xc7/0x2e0 → mas_empty_area → mas_alloc_cyclic
simple_offset_add → shmem_mknod → shmem_mkdir → vfs_mkdir
```

At 148 seconds `kblockd` faulted in `blk_mq_queue_tag_busy_iter` during
`blk_mq_timeout_work`. This was the second oops. No login by the 360-second
cutoff. WebKit was still running. Neither a guest OOM nor the IO-APIC timer
panic appeared in the trace. The first fault does not establish whether the
cause is emulation, device I/O or the guest kernel.

## Arch Linux

The raw serial capture already contains doubled text and overlapping escape
sequences before terminal rendering. The ISO's `archiso_head.cfg` enables
`SERIAL 0 115200`, but the kernel arguments in `archiso_sys-linux.cfg` omit
`console=`. At 55 seconds the default boot had loaded the kernel and was
loading the 234,071,356-byte initramfs. The menu corruption did not prevent
the default entry from starting.

After Tab at the countdown, appending `console=ttyS0,115200 loglevel=7`
made the following milestones visible (elapsed wall time):

| Seconds | Observation |
|---:|---|
| 111 | Linux 6.17.6-arch1-1 started printing. |
| 132 | Linux detected the 4 GiB virtio disk. |
| 171 | `/init` started. |
| 291–312 | Arch mounted `/dev/sr0`, then mounted the live filesystem from `/dev/loop0`. |
| 335 | The watchdog reported a 42-guest-second soft lockup in `modprobe`. Boot continued into cleanup. |
| 455 | A floppy read error on `fd0` preceded a kernel NULL dereference in `__handle_mm_fault` during `blkid`. The oops handler then faulted in `print_modules`. The probe stopped. |

`fd0` is separate from the installer (`sr0`) and target disk (`vda`). The
ordering alone does not establish a causal link. Neither installer trace
shows a guest out-of-memory kill or a WebKit termination. Both reach userspace
before kernel faults. Compare the same boot with JIT disabled to isolate
the translation path; zero compilation failures cannot establish correctness.

## Bundled Linux on iPhone

After enabling Developer Mode and trusting the developer, the **physical iPhone
13 mini** (iOS 27.2.1) booted bundled Linux 6.1.0 at 128 MiB. Both runs
completed with identical self-check output. JIT recorded zero compilation
failures; the interpreter recorded zero compiled blocks.

| Mode | Boot (s) | Guest run through self-check (s) |
|---|---:|---:|
| JIT | 19.64 | 53.18 |
| Interpreter | 53.41 | 451.60 |

One run per mode. The JIT run was 2.72× faster to boot and 8.49× faster
through the end of the quick check, including boot.

Separate **iPhone 17e Simulator**
tests on iOS 27.3, bundled x86_64 Linux 6.1.0, 128 MiB:

| Mode | Boot (s) | Guest run through self-check (s) | Result |
|---|---:|---:|---|
| JIT | 22.8 | 48.1 | CHECK done, zero compile failures |
| Interpreter | 23.1 | 203.8 | CHECK done, matching outputs |

These are individual simulator runs; they do not measure phone performance.

## Alpine Standard again, with larger thread stacks

Same iPad, VM, memory and boot command, with engine patch `0005` (QEMU's threads had overflowed their stacks during downloads).
It did not help:

- `/init` ran at 62 s.
- At 141 s, `find` reported three I/O errors in `/media/cdrom`: `boot/dtbs-lts`, `boot/grub` and `efi/boot`.
- At 160 s, a NULL dereference in `pidfs_add_pid` during `fork` of `init`, then further faults.

The first run crashed in another function, `mas_ascend`. Both walk linked structures, so memory corruption is more likely than one
badly translated function. The I/O errors come first and are a lead. Not tried: JIT off, less memory, the same ISO on the Mac.
Alpine **Virt** 3.25.1 at 192 MiB boots on the Mac and installs packages over the network.

## Cause and fix

The crashes were ours. Emscripten's `recvmsg` wrote all buffers after the first too far along, by the number of bytes already read.
QEMU reads disks through it, and Linux spreads large reads over many buffers. So each such read overwrote other guest memory, and left
the intended buffers with old data: the I/O errors. Fixed in `engine/toolchain.sed` (P12).

How it was found, all with the ISOs above:

| Setup | Result |
|---|---|
| Mac, WebAssembly engine, 1,024 and 512 MiB, JIT on; 1,024 MiB, JIT off | Kernel fault while the disks are scanned |
| Same QEMU source as a Linux program, compiler and interpreter, 2 runs each | Login |
| Alpine Virt, 192 MiB, with a second, writable disk | Kernel fault; without that disk it had worked |
| With the fix: Standard at 1,024 and 512 MiB, Virt at 192 MiB, all with the disk | Login |
| With the fix, **iPad**, Standard at 1,024 MiB | Login after 373 s, no fault, no I/O error |

`tests/devices.spec.mjs` reads and writes a disk with random contents. It crashed the guest's kernel before the fix.

The soft lockup warnings were a second bug: the guest's clock jumped ahead by 43 s (P13). With both fixes, two Mac boots had no
warning, and one that was checked kept the TSC as its clock. Not yet repeated on the iPad, and Arch has not been tried again.

A disk that a VM wrote before the fix may hold damaged data, since the guest acted on what it misread.
