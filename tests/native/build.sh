#!/bin/sh
# Builds the app's device servers as a Mac program. Prints its path. SANITIZE=thread or address adds that check;
# address includes undefined behaviour in the C code, except unaligned access: libslirp lays headers over packets,
# which arm64 and x86 handle, and pointer arithmetic on NULL: ip_reass() replaces the result before using it.
set -eu
cd "$(dirname "$0")/../.."
out="engine/.cache/native-${SANITIZE:-plain}"
slirp=native/slirp/lib
mkdir -p "$out"
swift='' c='-O1 -g -std=gnu99 -w'
[ -z "${SANITIZE:-}" ] || { swift="-sanitize=$SANITIZE" c="$c -fsanitize=$SANITIZE"; }
[ "${SANITIZE:-}" != address ] || { swift="$swift -sanitize=undefined" c="$c -fsanitize=undefined -fno-sanitize-recover=undefined -fno-sanitize=alignment,pointer-overflow"; }
for f in "$slirp"/upstream/*.c "$slirp"/glib.c; do
  o="$out/$(basename "$f").o"
  # shellcheck disable=SC2086
  [ "$o" -nt "$f" ] && [ "$o" -nt "$slirp/include/glib.h" ] && [ "$o" -nt "$0" ] || xcrun clang $c -I"$slirp/include" -c "$f" -o "$o"
done
# shellcheck disable=SC2086
swiftc -D TESTING -warnings-as-errors $swift -I "$slirp/include" \
  app/Bigos/LoopbackListener.swift app/Bigos/Devices/*.swift app/Bigos/Network/*.swift tests/native/main.swift \
  "$out"/*.o -o "$out/devices"
echo "$out/devices"
