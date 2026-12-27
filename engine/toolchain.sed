# Fixes to QEMU's emsdk-wasm-cross.docker, applied by build.sh.
# zlib.net removes old releases when a new one ships.
s#https://zlib.net/zlib-#https://github.com/madler/zlib/releases/download/v1.3.1/zlib-#
# Do not skip TLS verification.
s#curl -Lks#curl -Ls#
# Keep the sources of the libraries that are linked into the engine. compile.sh takes their notices from them.
$a\
COPY --from=glib-dev /glib /src/glib\
COPY --from=libffi-dev /libffi /src/libffi\
COPY --from=zlib-dev /zlib /src/zlib\
COPY --from=pixman-dev /pixman /src/pixman
