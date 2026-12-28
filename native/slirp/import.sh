#!/bin/sh
# Copies the pinned libslirp into lib/upstream and applies patches/. Run it after changing the pin, and look at the diff.
set -eu
cd "$(dirname "$0")"
VERSION=4.9.9
COMMIT=822342ad49160b59d73de802f2b93cb9d6ed0acc
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
git clone -q --depth 1 -b "v$VERSION" https://gitlab.com/qemu-project/libslirp.git "$temp/src"
[ "$(git -C "$temp/src" rev-parse HEAD)" = "$COMMIT" ] || { echo "v$VERSION is not commit $COMMIT" >&2; exit 1; }
rm -rf lib/upstream && mkdir -p lib/upstream
cp "$temp"/src/src/*.c "$temp"/src/src/*.h lib/upstream/
cp "$temp/src/LICENSE" "$temp/src/COPYRIGHT" .
echo "$VERSION" | { IFS=. read -r major minor micro
  sed -e "s/@SLIRP_MAJOR_VERSION@/$major/" -e "s/@SLIRP_MINOR_VERSION@/$minor/" -e "s/@SLIRP_MICRO_VERSION@/$micro/" \
      -e "s/@SLIRP_VERSION_STRING@/\"$VERSION\"/" "$temp/src/src/libslirp-version.h.in" > lib/upstream/libslirp-version.h; }
for p in patches/*.patch; do patch -s -d lib/upstream -p1 < "$p"; done
