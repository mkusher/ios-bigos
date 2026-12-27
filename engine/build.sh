#!/bin/sh
# Builds the guest and QEMU in Docker, and writes web/engine/.
#   engine/build.sh           build (incremental after the first run)
#   engine/build.sh --clean   discard the cached QEMU tree first
set -eu
cd "$(dirname "$0")/.."
. engine/pins.env
[ -f node_modules/xterm-pty/emscripten-pty.js ] || npm ci
[ "${1:-}" != --clean ] || docker volume rm -f bigos-qemu-work >/dev/null
mkdir -p engine/.cache web/engine

[ -f engine/.cache/toolchain.docker ] || {
  raw=$(echo "$QEMU_REPO" | sed 's#//github.com/#//raw.githubusercontent.com/#')
  curl -sSfL "$raw/$QEMU_COMMIT/tests/docker/dockerfiles/emsdk-wasm-cross.docker" -o engine/.cache/toolchain.docker
}
sed -f engine/toolchain.sed engine/.cache/toolchain.docker | docker build -t bigos-toolchain -

docker build --output type=local,dest=engine/.cache/guest \
  --build-arg LINUX_TAG="$LINUX_TAG" --build-arg SAMPLE_COMMIT="$SAMPLE_COMMIT" \
  --build-arg BUSYBOX_VERSION="$BUSYBOX_VERSION" engine/guest

docker run --rm --init --env-file engine/pins.env \
  -v bigos-qemu-work:/work \
  -v "$PWD/engine":/engine:ro \
  -v "$PWD/node_modules/xterm-pty/emscripten-pty.js":/ptylib/libemscripten-pty.js:ro \
  -v "$PWD/web/engine":/out \
  bigos-toolchain /engine/compile.sh

cp engine/.cache/guest/kernel.img engine/.cache/guest/rootfs.bin web/engine/
node engine/manifest.mjs
