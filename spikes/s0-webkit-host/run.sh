#!/bin/sh
# Builds with the Command Line Tools only; a full Xcode is not needed.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
swiftc -O -swift-version 5 "$here/main.swift" -o "$out/probe"
"$out/probe" "$here/web"
