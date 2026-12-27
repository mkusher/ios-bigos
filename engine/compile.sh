#!/bin/bash
# Runs inside the toolchain container; see build.sh.
set -euo pipefail
target=qemu-system-x86_64
src=/work/qemu build=/work/build
# Only what `-M pc -vga none -nic none -kernel` needs.
firmware="bios-256k.bin kvmvapic.bin linuxboot_dma.bin"
configure_args=(--cpu=wasm64 --enable-wasm64-32bit-address-limit --static
  --disable-tools --disable-docs --disable-debug-info --disable-sdl --target-list=x86_64-softmmu)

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

# The link flags in emscripten.txt are read only when configuring.
config_key="${configure_args[*]} $(sha256sum < $src/configs/meson/emscripten.txt)"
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
