# Licenses

## This repository

| Path | License |
|---|---|
| `engine/patches/` | GPL-2.0-or-later, see [`engine/patches/LICENSE`](engine/patches/LICENSE). This covers our changes. Upstream code, including the context lines in the patches, retains its original licenses |
| `tools/vscode-LICENSE.txt` | Microsoft's MIT notice for VS Code, kept here because the xterm.js package lacks it |
| Everything else | MIT, see [`LICENSE`](LICENSE) |

The upstream files that the patches change have different licenses:

| File | Upstream license |
|---|---|
| `tcg/wasm64.c` | GPL-2.0-or-later |
| `util/main-loop.c` | MIT |
| `configs/meson/emscripten.txt` | No notice of its own, so QEMU's default applies: GPL-2.0-or-later |

## Builds

A build adds the components below. They are not in this repository and keep their own licenses. The build copies their
license texts to `web/licenses/`, which the app bundles. `NOTICES.txt` files there hold the copyright and license
comments of the source files that were compiled. Versions are pinned in `engine/pins.env`, `package-lock.json`
and QEMU's `emsdk-wasm-cross.docker`.

| Component | Used in | License | Texts in `web/licenses/` |
|---|---|---|---|
| QEMU | Engine, option ROMs | GPL-2.0-only as a whole; individual files vary | `qemu/` |
| libfdt | Engine | GPL-2.0-or-later or BSD-2-Clause | `libfdt/` |
| GLib | Engine | LGPL-2.1-or-later; some files vary | `glib/` |
| PCRE2 | Engine | BSD-3-Clause with an exception | `pcre2/` |
| libffi, Pixman | Engine | MIT | `libffi/`, `pixman/` |
| zlib | Engine | Zlib | `zlib/` |
| Emscripten runtime | Engine | MIT or NCSA | `emscripten/` |
| musl | Engine | MIT; some files vary | `musl/` |
| LLVM compiler-rt | Engine | Apache-2.0 with LLVM exceptions | `llvm/` |
| SeaBIOS | `bios-256k.bin` | LGPL-3.0; some files vary | `seabios/` |
| Linux | `kernel.img` | GPL-2.0-only as a whole, with the [Linux syscall note](https://spdx.org/licenses/Linux-syscall-note.html) exception for programs that use its system calls; individual files vary | `linux/` |
| BusyBox | `rootfs.bin` | GPL-2.0-only | `busybox/` |
| glibc | Linked into BusyBox | LGPL-2.1-or-later; some files vary | `glibc/` |
| GCC runtime library | Linked into BusyBox | GPL-3.0-or-later with the GCC Runtime Library Exception | `gcc/` |
| xterm.js and its fit add-on | Page | MIT | `xterm.js/`, `xterm-addon-fit/` |
| VS Code modules | Inside xterm.js | MIT | `vscode/` |
| xterm-pty | Page, engine | MIT | `xterm-pty/` |

The notices are collected automatically, so check them before a release:

- For libffi, zlib and SeaBIOS they cover all candidate source files, not only the compiled ones.
- Emscripten, musl, LLVM compiler-rt, glibc and the GCC runtime have only the license and copyright files that their
  projects or Ubuntu packages provide.
- Notices in files that generate code, but are not compiled themselves, are not included.

This list was compiled from the link commands and package contents. It is not legal advice.
