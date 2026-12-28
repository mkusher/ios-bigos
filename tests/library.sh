#!/bin/sh
set -eu
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
swiftc app/Bigos/Network/NetworkSettings.swift app/Bigos/VMLibrary.swift app/Bigos/LocalMedia.swift tests/library.swift -o "$dir/library-tests"
"$dir/library-tests"
