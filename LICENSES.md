# Licenses

## This repository

| Path | License |
|---|---|
| `engine/patches/` | GPL-2.0-or-later, see [`engine/patches/LICENSE`](engine/patches/LICENSE). This covers our changes. Upstream code, including the context lines in the patches, retains its original licenses |
| `tools/vscode-LICENSE.txt` | Microsoft's MIT notice for VS Code, kept here because the xterm.js package lacks it |
| `native/slirp/`, except `lib/glib.c`, `lib/include/`, `patches/` and `import.sh` | [libslirp](https://gitlab.com/qemu-project/libslirp) 4.9.9 with the changes in `native/slirp/patches/`, under the same licenses: BSD-3-Clause, some files MIT. See [`native/slirp/LICENSE`](native/slirp/LICENSE) and [`COPYRIGHT`](native/slirp/COPYRIGHT) |
| Everything else | MIT, see [`LICENSE`](LICENSE) |

The upstream files that the patches change have different licenses:

| File | Upstream license |
|---|---|
| `tcg/wasm64.c` | GPL-2.0-or-later |
| `util/main-loop.c` | MIT |
| `configs/meson/emscripten.txt` | No notice of its own, so QEMU's default applies: GPL-2.0-or-later |

## Builds

A build adds the components below. Except for libslirp, they are not in this repository. All keep their own licenses. The build copies their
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
| libslirp | Native app | BSD-3-Clause; some files MIT | `libslirp/` |
| xterm.js and its fit add-on | Page | MIT | `xterm.js/`, `xterm-addon-fit/` |
| VS Code modules | Inside xterm.js | MIT | `vscode/` |
| xterm-pty | Page, engine | MIT | `xterm-pty/` |

The notices are collected automatically, so check them before a release:

- For libffi, zlib and SeaBIOS they cover all candidate source files, not only the compiled ones.
- Emscripten, musl, LLVM compiler-rt, glibc and the GCC runtime have only the license and copyright files that their
  projects or Ubuntu packages provide.
- Notices in files that generate code, but are not compiled themselves, are not included.

This list was compiled from the link commands and package contents. It is not legal advice.

## Upstream notices for QEMU patch context

These notices accompany the upstream lines included in the source patches.
The full GPL version 2 text is linked in the repository license table above.

### `tcg/wasm64.c`

```text
SPDX-License-Identifier: GPL-2.0-or-later

WebAssembly backend with forked TCI, based on tci.c

Copyright (c) 2009, 2011, 2016 Stefan Weil

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU General Public License as published by
the Free Software Foundation, either version 2 of the License, or
(at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
GNU General Public License for more details.

You should have received a copy of the GNU General Public License
along with this program.  If not, see <http://www.gnu.org/licenses/>.
```

### `util/main-loop.c`

```text
QEMU System Emulator

Copyright (c) 2003-2008 Fabrice Bellard

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL
THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```
