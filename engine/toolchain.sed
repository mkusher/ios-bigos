# Fixes to QEMU's emsdk-wasm-cross.docker, applied by build.sh.
# zlib.net removes old releases when a new one ships.
s#https://zlib.net/zlib-#https://github.com/madler/zlib/releases/download/v1.3.1/zlib-#
# Do not skip TLS verification.
s#curl -Lks#curl -Ls#
