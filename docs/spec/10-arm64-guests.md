# ARM64 guests

Status: **accepted, not built.** Decided 2026-12-27: users should be able to run Linux images built for `aarch64`. The boot design is
[tested in ordinary QEMU](#tested-so-far); no ARM64 guest has run in the wasm engine yet.

## Goal

Import or download an `aarch64` Linux image, and use it like an x86_64 one: serial console, disks, network and shares, one VM at a time, one CPU.

The first targets are **Alpine virt** (installer ISO) and **Debian nocloud** (ready-made disk).

ARM64 code does **not** run natively. iPadOS gives apps no hypervisor, so the path is still guest code → TCG → wasm → machine code. It
may be faster or slower than x86_64. Speed is measured, but it does not decide whether this is built.

An image must support UEFI, a serial console on `ttyAMA0`, and virtio disks. That rules out:

- images for real boards, such as Raspberry Pi
- images that need a display, including Windows and most desktop systems
- 32-bit ARM systems

## Tested so far

The pinned QEMU, built for Linux on a Mac (M4), with the flash change of [P9](#engine), `cortex-a72`, one CPU, a 64 MiB code cache and no
network. This shows what boots and how much memory it needs. It says **nothing about speed** in the wasm engine.

| Image | Started by | Fails with | Works with |
|---|---|---:|---:|
| Alpine virt 3.25.1 ISO | UEFI (EDK2) | 192 MiB | 208 MiB and more |
| Alpine virt 3.25.1 ISO | UEFI (U-Boot 2025.01), as a virtio disk | 128 MiB | 160 MiB |
| Alpine virt 3.25.1 ISO | its kernel, passed to QEMU | — | 128 MiB |
| Debian 13 nocloud | UEFI (EDK2) | 256 MiB | 320 MiB and more |
| Debian 13 nocloud | UEFI (U-Boot 2025.01) | 224 MiB | 256 MiB |

"Works" means a login prompt for Alpine, and the first-boot setup prompt for Debian. Both used the serial console without a boot script.
With too little memory under EDK2, the boot menu appears and then nothing happens: **no error is shown**.

## Findings in the QEMU source

| # | Finding | Consequence |
|---|---|---|
| F1 | `virt` always creates two 64 MiB flash chips, and on wasm they come out of the heap. The firmware file is also 64 MiB, but only its first 2 MiB hold data | [P9](#engine) makes the chips small. EDK2 boots from them |
| F2 | The wasm backend has no 128-bit loads and stores, and TCG does not split them when it emulates an MMU. Every pair of 64-bit registers (`ldp`, `stp`) and every 128-bit SIMD access becomes a helper call, followed by a call into JavaScript for Asyncify | Compilers use pairs in most function entries and exits. Likely the largest avoidable cost. [P10](#engine) |
| F3 | x86 guests get an `atomic.fence` before ordinary loads and stores. ARM guests get one only where their code asks | A gain for ARM64, of unknown size |
| F4 | The backend, our JIT patches and the counters do not depend on the guest | No second JIT to maintain |

## Design

| # | Decision | Why | Rejected |
|---|---|---|---|
| AD1 | A second engine binary, `qemu-system-aarch64`, loaded only for ARM64 VMs | QEMU builds one binary per target. No memory cost for x86_64 VMs | — |
| AD2 | Machine `virt`, without all other boards | QEMU's board for Linux guests, and what generic images expect | `raspi*`, `sbsa-ref` |
| AD3 | CPU `cortex-a72` | Runs every ARMv8.0 distribution. No pointer authentication, which would run in slow helpers. UTM's default too | `max`: many features that are slow to emulate |
| AD4 | EDK2 firmware, the build that comes with the pinned QEMU | The reference for UEFI on `virt`. Boots both target images unchanged | U-Boot: needs 50-70 MiB less, but did not find an ISO on `virtio-scsi`. Keep as an alternative. Starting the image's kernel directly: the app would have to read every file system |
| AD5 | Boot settings are not saved. Firmware finds `EFI/BOOT/BOOTAA64.EFI` on its own | Both images have it, and it needs no per-VM file | A saved settings chip per VM, if an installed system needs it |
| AD6 | The small bundled guest is also built for ARM64, but **only for tests** | Needed to check correctness and compare speed. Users who want ARM64 want distributions | Shipping it: about 12 MiB for little use |

```
qemu-system-aarch64 -M virt,gic-version=3 -cpu cortex-a72 -nographic -smp 1 -m 512M
  -accel tcg,tb-size=64 -L /firmware -bios edk2-aarch64-code.fd -no-reboot
  -blockdev driver=nbd,node-name=disk-ID,…                            as in 06-storage.md
  -device virtio-blk-pci,drive=disk-ID,bootindex=2                    disk
  -device virtio-scsi-pci -device scsi-cd,drive=disk-ID,bootindex=1   ISO; virt has no IDE
```

## Requirements

### Engine

- **G1** `engine/build.sh` builds both targets from the same source and patches. An option builds only one.
- **G2** The ARM64 device list is our own file, passed with `--with-devices-aarch64=`: `virt`, virtio and `scsi-cd`. Do not use
  `--without-default-devices`, which would change the x86_64 build as well.
- **G3** `engine/memory.mjs` treats both binaries, so ARM64 VMs get the same [heap sizes](01-engine.md#our-patches).
- **G4** Ship the firmware cut to its first 2 MiB. Fail the build if the part cut off contains anything but padding.
- **G5** License texts include EDK2 and what it contains, in `web/licenses/` and [LICENSES.md](../../LICENSES.md).

| Patch | What | Notes |
|---|---|---|
| **P9** | `virt`: flash chips of 4 MiB and 1 MiB instead of 64 MiB each | In `virt_flash_map` and `virt_flash_fdt`. Their addresses stay the same, and the device tree must report the new sizes. Tested as above |
| **P10** | Split 128-bit guest accesses into two 64-bit ones on wasm | In `use_two_i64_for_i128`. TCG already does this for user-mode emulation, and with one CPU it drops the atomicity requirement. Shared code: x86_64 uses it for SSE, so it may gain too, and needs [its checks](04-verification.md#always) again |

### Page and bridge

- **G6** `VMConfig` gets `arch: 'x86_64' | 'aarch64'`, default `x86_64`. The page accepts only these two values and takes the binary, machine, CPU,
  firmware and CD-ROM device from a fixed table. Coordinate with [bridge version 2](03-bridge.md).
- **G7** The manifest lists files per architecture, and the page loads only those it needs. An x86_64 VM must not load EDK2 or the ARM64 engine.
- **G8** `boot.kernel: 'bundled'` with `aarch64` is refused, except in test builds of the bundle.
- **G9** `?arch=aarch64` works without the app, for tests.

### App and library

- **G10** `config.json` gets `arch`. A file without it means `x86_64`. Follow [L1](09-vm-library.md#on-disk) for `schema`. The architecture cannot be
  changed later, because the disk holds programs for that CPU.
- **G11 Detect the architecture on import**, and preselect it:

  | Found | Architecture |
  |---|---|
  | `EFI/BOOT/BOOTAA64.EFI` only, in the ISO or the EFI system partition | `aarch64` |
  | `EFI/BOOT/BOOTX64.EFI` or a BIOS boot sector only | `x86_64` |
  | Both, or neither | Ask |

  File names are only a hint. The user can override the choice, with a warning. The readers for ISO 9660, GPT and FAT take untrusted input:
  check every offset, limit how much is read, and test with damaged files.
- **G12 Memory.** Offer ARM64 VMs 256 MiB and more. Default to 256 for Alpine and **512 for other images**, since too little memory fails silently.
  If no kernel output follows the boot menu within a few minutes, suggest more memory.
- **G13** Show the architecture in the VM list, the VM's details and "New VM".
- **G14** Catalogue entries may use `arch: "aarch64"`. [I9](09-vm-library.md#images) applies as for x86_64.

**Shutdown** ([L7](09-vm-library.md#managing-vms)): with UEFI, `virt` offers ACPI, so `system_powerdown` should work as on x86_64. Test it with both images.

## Steps

### Step 1: spike

`spikes/s4-arm64/`, on a Mac, with its own build and Docker volume, so it does not disturb `engine/`.

1. Build the engine with our patches and P9. Boot the test guest, and run `selfcheck` with the JIT on and off.
2. Boot Alpine virt through EDK2 from an NBD disk with 256 MiB, then Debian nocloud with 512 MiB.
3. Add P10 and repeat. Run `bench` on the test guest for both architectures, in turns, median of 3 after one discarded run.
4. Try GICv2, and `cortex-a76`, which adds single-instruction atomics (LSE).

Record boot time, peak memory, counters, and the size of the binary.

### Gate

- `selfcheck` gives the same output with the JIT on and off, and its hashes match the independent references.
- Alpine reaches its login prompt in at most 1.5×† the time of x86_64 Alpine on the same Mac.
- Peak memory for Alpine with 256 MiB is no more than 10%† above x86_64 with 256 MiB.

† are proposals. If time or memory misses its limit, look for the cause and decide again. If results are wrong, nothing ships until they are fixed.

### Step 2: import in the app

G1-G13. **After this step users can import their own ARM64 ISO, raw or qcow2 file**, using the local import that exists for x86_64.

### Step 3: catalogue

Add Alpine and Debian for ARM64 (G14), once downloads work ([09](09-vm-library.md#images)).

## Verification

- [ ] **AV1** Test guest boots with the JIT on and off; `uname -srm` prints `Linux 6.1.0 aarch64`
- [ ] **AV2** `selfcheck`: hashes and `int64` match the references. Compare `float` only between the two modes, since the math library may round
  differently from x86_64
- [ ] **AV3** A compiled guest test for P10: `ldp`, `stp` and 128-bit SIMD accesses that are aligned, unaligned, and cross into a page that is missing
  or read-only. Registers must be unchanged after a fault
- [ ] **AV4** The same test covers `ldxr`/`stxr` loops, condition flags, and shifts by 0 and by the register width
- [ ] **AV5** `info mtree` shows flash chips of 4 MiB and 1 MiB
- [ ] **AV6** Alpine: install to disk, restart the app, boot from the disk
- [ ] **AV7** Debian nocloud: finish the first-boot questions, log in, restart, log in again
- [ ] **AV8** Network and a shared folder work in both, once those exist
- [ ] **AV9** Detection is right for the ARM64 and x86_64 editions of Alpine and Debian. Damaged files give an error, not a crash
- [ ] **AV10** x86_64: `test:qemu` passes, no benchmark is more than 5%† slower, and starting a VM loads no ARM64 files
- [ ] **AV11** Existing configurations load as x86_64. An unknown `arch` is refused by app and page
- [ ] **AV12** iPad: Alpine with 256 MiB and Debian with 512 MiB reach a login. Record time and memory each second

`test:qemu`, `bench` and `test:app` take the architecture as an option and record it in their results.

## Risks

| Risk | Response |
|---|---|
| **Memory on the iPad.** Useful images want 512 MiB, which means a 768 MiB heap, and that has not been tested under real memory pressure | AV12 early. Alpine with 256 MiB is the fallback. U-Boot would save 50-70 MiB |
| Slow boot: Debian starts far more services than Alpine | Measure in the spike. Prefer small images in the catalogue |
| Translation bugs that x86_64 guests never triggered | AV2-AV4, and comparison with the interpreter |
| The app grows by a second engine, roughly 17 MiB if it is as large as the first | Trim devices (G2) |

## Open questions

- Do installed systems always leave a `BOOTAA64.EFI` behind? If not, AD5 needs a saved settings chip.
- Why did EDK2 not boot the Alpine ISO as a plain virtio disk, with 192 and 208 MiB? Not investigated, since `scsi-cd` works.
- Which other images do users want? Each has to meet the three conditions under [Goal](#goal).
