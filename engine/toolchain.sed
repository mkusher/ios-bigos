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
# Make Emscripten's getaddrinfo usable for QEMU's sockets (spec patch P6): it refuses AI_ADDRCONFIG, which QEMU always
# sets, and in 64-bit builds it stores the host name, a JS string, as the ai_canonname pointer.
$a\
RUN perl -0777 -pi -e 's/if [(]flags & [{]{3} cDefs[.]AI_ADDRCONFIG [}]{3}[)] [{][^;]*;[^}]*[}]//s or die "AI_ADDRCONFIG"; s/ai_canonname, .canon.,/ai_canonname, 0,/ or die "ai_canonname"' /emsdk/upstream/emscripten/src/lib/libcore.js
# Emscripten's recvmsg writes every buffer after the first too far along, by the number of bytes already read. QEMU reads
# disks through it, so this overwrote guest memory and left the real buffers with old data (spec patch P12).
$a\
RUN perl -0777 -pi -e 's/HEAPU8[.]set[(]buf, iovbase [+] bytesRead[)]/HEAPU8.set(buf, iovbase)/ or die "recvmsg"' /emsdk/upstream/emscripten/src/lib/libsyscall.js
# WebKit works out performance.timeOrigin anew on each access, and it varies by 20 us. Time then goes backwards now and
# then, which Linux takes for a wrapped HPET counter: its clock jumps ahead by 43 s. Read it once per thread (P13).
$a\
RUN perl -0777 -pi -e 's/performance[.]timeOrigin [+]/(performance.fixedOrigin ??= performance.timeOrigin) +/g == 2 or die "timeOrigin"' /emsdk/upstream/emscripten/src/lib/libcore.js
