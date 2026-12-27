#!/bin/sh
# Compile the actual device target and verify its packaged resources without provisioning.
set -eu
cd "$(dirname "$0")/.."
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
xcodebuild -quiet -project spikes/m0-ios/Probe.xcodeproj -scheme Probe -configuration Release \
  -destination 'generic/platform=iOS' -derivedDataPath "$out" CODE_SIGNING_ALLOWED=NO build
app="$out/Build/Products/Release-iphoneos/Probe.app"
check() {
  actual=$(plutil -extract "$1" raw "$app/Info.plist")
  if [ "$actual" != "$2" ]; then
    echo "$1: expected '$2', got '$actual'" >&2
    exit 1
  fi
}
check CFBundleDisplayName 'Bigos Shell'
check CFBundleIcons.CFBundlePrimaryIcon.CFBundleIconName AppIcon
check 'CFBundleIcons~ipad.CFBundlePrimaryIcon.CFBundleIconName' AppIcon
check NSAppTransportSecurity.NSAllowsLocalNetworking true
xcrun assetutil --info "$app/Assets.car" > "$out/assets.json"
grep -q '"BigosLogo"' "$out/assets.json"
for file in probe.html bench-worker.js gc-worker.js share-worker.js; do
  cmp "spikes/s0-webkit-host/web/$file" "$app/web/$file"
done
echo 'iOS probe, branding, loopback configuration and worker resources passed.'
