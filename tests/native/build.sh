#!/bin/sh
# Builds the app's device servers as a Mac program. Prints its path. SANITIZE=thread or address adds that check.
set -eu
cd "$(dirname "$0")/../.."
out="engine/.cache/native-${SANITIZE:-plain}"
mkdir -p "$out"
swiftc -D TESTING -warnings-as-errors ${SANITIZE:+-sanitize="$SANITIZE"} \
  app/Bigos/LoopbackListener.swift app/Bigos/Devices/*.swift tests/native/main.swift -o "$out/devices"
echo "$out/devices"
