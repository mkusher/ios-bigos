#!/bin/bash
# Developer fixtures only. Print the verified local path for the boot probes.
set -euo pipefail
case "${1:-}" in
  cirros)
    url=https://download.cirros-cloud.net/0.6.3/cirros-0.6.3-x86_64-disk.img
    bytes=21692416
    hash=7d6355852aeb6dbcd191bcda7cd74f1536cfe5cbf8a10495a7283a8396e4b75b ;;
  alpine-virt)
    url=https://dl-cdn.alpinelinux.org/alpine/v3.25/releases/x86_64/alpine-virt-3.25.1-x86_64.iso
    bytes=71303168
    hash=898a1dbca84095f8d154feb34c190d2e7d0c158057bf4013b41b666212d57352 ;;
  alpine-tiny)
    url=https://dl-cdn.alpinelinux.org/alpine/v3.25/releases/cloud/alpine-3.25.1-x86_64-tiny-r0.qcow2
    bytes=105971712
    hash=b5a7672d0198ae33c8681652b58157a0ecb8b6d6731dff01cdda280df0279c96f51a85474b59fecd06d31e680159929d4bb526619eaa90f04aaf74c27cf51849 ;;
  *) echo "usage: bash $0 cirros|alpine-virt|alpine-tiny" >&2; exit 2 ;;
esac
dir=$(mktemp -d "${TMPDIR:?}/bigos.XXXXXXXX")
trap 'rm -f "$dir/download"; rmdir "$dir" 2>/dev/null || true' EXIT
curl -fsSL --proto '=https' --proto-redir '=https' --max-filesize "$bytes" "$url" -o "$dir/download"
if [[ $(wc -c < "$dir/download") -ne $bytes ]]; then
  echo "Unexpected image size" >&2
  exit 1
fi
actual=$(shasum -a "$((${#hash} * 4))" < "$dir/download")
if [[ ${actual%% *} != "$hash" ]]; then
  echo "Publisher checksum mismatch" >&2
  exit 1
fi
mv "$dir/download" "$dir/${url##*/}"
echo "$dir/${url##*/}"
