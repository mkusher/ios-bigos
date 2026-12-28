#!/bin/bash
# Runs inside the toolchain container; see build.sh.
set -euo pipefail
target=qemu-system-x86_64
src=/work/qemu build=/work/build
# Only what `-M pc -vga none -nic none -kernel` needs.
firmware="bios-256k.bin kvmvapic.bin linuxboot_dma.bin"
# --disable-coroutine-pool: each pooled coroutine holds 2 MiB of the small wasm heap (spec patch P7).
configure_args=(--cpu=wasm64 --enable-wasm64-32bit-address-limit --static
  --disable-tools --disable-docs --disable-debug-info --disable-sdl --disable-coroutine-pool --target-list=x86_64-softmmu)

export EMCC_CFLAGS="-L/ptylib -lemscripten-pty.js -Wno-unused-command-line-argument"

if [ ! -d $src/.git ]; then
  git init -q $src
  git -C $src fetch -q --depth 1 "$QEMU_REPO" "refs/tags/$QEMU_TAG"
fi
[ "$(git -C $src rev-parse 'FETCH_HEAD^{commit}')" = "$QEMU_COMMIT" ] || { echo "QEMU tag moved" >&2; exit 1; }

stamp=$(cat /engine/patches/*.patch | sha256sum)
if [ "$(cat /work/patches.stamp 2>/dev/null)" != "$stamp" ]; then
  git -C $src checkout -qf "$QEMU_COMMIT"
  git -C $src clean -fdq -e subprojects   # files added by earlier patches
  for p in /engine/patches/*.patch; do git -C $src apply "$p"; done
  echo "$stamp" > /work/patches.stamp
fi

# The link flags in emscripten.txt are read only when configuring, and ninja does not track Emscripten's own files.
config_key="${configure_args[*]} $(cat $src/configs/meson/emscripten.txt /emsdk/upstream/emscripten/src/lib/{libcore,libsyscall}.js | sha256sum)"
[ "$(cat $build/.configured 2>/dev/null)" = "$config_key" ] || rm -rf $build
mkdir -p $build && cd $build
if [ ! -f .configured ]; then
  emconfigure $src/configure "${configure_args[@]}"
  echo "$config_key" > .configured
fi
emmake make -j"$(nproc)" $target.js

mkdir -p /out/firmware
cp $target.js $target.wasm /out/
for f in $firmware; do cp "$src/pc-bios/$f" /out/firmware/; done

# License texts and copyright notices of everything linked into the engine or shipped as firmware.
lic=/out-licenses em=/emsdk/upstream/emscripten
notices() { perl /engine/guest/notices.pl "$1"; }
compiled() { ninja -C "$1" -t deps | sed -n 's/^    //p' | sort -u; }   # sources and headers, relative to $1

grep -aq "$SEABIOS_TAG-" /out/firmware/bios-256k.bin || { echo "SEABIOS_TAG does not match bios-256k.bin" >&2; exit 1; }
[ -d /work/seabios-$SEABIOS_TAG ] || {
  git clone -q --depth 1 -b "$SEABIOS_TAG" -c advice.detachedHead=false https://github.com/coreboot/seabios /work/seabios.tmp
  mv /work/seabios.tmp /work/seabios-$SEABIOS_TAG
}

mkdir -p $lic/{qemu,libfdt,glib,pcre2,libffi,zlib,pixman,seabios,emscripten,musl,llvm}
cp $src/{LICENSE,COPYING,COPYING.LIB} $lic/qemu/
cp $src/subprojects/dtc/{README.license,BSD-2-Clause,GPL} $lic/libfdt/
cp -RL /src/glib/{COPYING,LICENSES} $lic/glib/
cp /src/glib/subprojects/pcre2-*/LICENCE $lic/pcre2/
cp /src/libffi/LICENSE $lic/libffi/
cp /src/zlib/LICENSE $lic/zlib/
cp /src/pixman/COPYING $lic/pixman/
cp /work/seabios-$SEABIOS_TAG/COPYING{,.LESSER} $lic/seabios/
cp $em/LICENSE $lic/emscripten/
cp $em/system/lib/libc/musl/COPYRIGHT $lic/musl/
cp $em/system/lib/compiler-rt/LICENSE.TXT $lic/llvm/

cd $build
{ compiled . | grep -v /subprojects/dtc/; ls $src/pc-bios/optionrom/{linuxboot_dma.c,kvmvapic.S,*.h}; } | notices $src > $lic/qemu/NOTICES.txt
compiled . | notices $src/subprojects/dtc > $lic/libfdt/NOTICES.txt
cd /src/glib/_build
compiled . | grep -v subprojects/pcre2 | notices /src/glib > $lic/glib/NOTICES.txt
compiled . | grep subprojects/pcre2 | notices /src/glib/subprojects > $lic/pcre2/NOTICES.txt
cd /src/pixman/_build
compiled . | notices /src/pixman > $lic/pixman/NOTICES.txt
# These have no usable build record, so take all sources that could have been compiled.
find /src/libffi/{src/*.c,src/wasm,include} -type f | notices /src/libffi > $lic/libffi/NOTICES.txt
find /src/zlib -maxdepth 1 -name '*.[ch]' | notices /src/zlib > $lic/zlib/NOTICES.txt
find /work/seabios-$SEABIOS_TAG/src -type f | notices /work/seabios-$SEABIOS_TAG > $lic/seabios/NOTICES.txt
