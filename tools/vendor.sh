#!/bin/sh
# Copies the page's npm libraries to web/vendor/ and their license texts to web/licenses/. Runs after npm ci.
set -eu
cd "$(dirname "$0")/.."
npm=node_modules out=web/licenses
mkdir -p web/vendor $out/bigos-shell $out/xterm.js $out/xterm-addon-fit $out/xterm-pty $out/vscode $out/libslirp
cp $npm/@xterm/xterm/lib/xterm.js $npm/@xterm/xterm/css/xterm.css $npm/@xterm/addon-fit/lib/addon-fit.js web/vendor/
cp $npm/xterm-pty/index.js web/vendor/xterm-pty.js

cp LICENSE $out/bigos-shell/
# The patch license gets a new name in the bundle, so point the link at it.
sed -e 's#(engine/patches/LICENSE)#(LICENSE.qemu-patches)#' -e 's#(native/slirp/#(../libslirp/#g' LICENSES.md > $out/bigos-shell/LICENSES.md
cp engine/patches/LICENSE $out/bigos-shell/LICENSE.qemu-patches
cp $npm/@xterm/xterm/LICENSE $out/xterm.js/
cp $npm/@xterm/addon-fit/LICENSE $out/xterm-addon-fit/
cp $npm/xterm-pty/LICENSE.txt $out/xterm-pty/LICENSE
# xterm.js contains VS Code modules, but its npm package has no copy of their license.
cp tools/vscode-LICENSE.txt $out/vscode/LICENSE
# Part of the native app, not of the page. Several of its files have notices of their own.
cp native/slirp/LICENSE native/slirp/COPYRIGHT $out/libslirp/
ls native/slirp/lib/upstream/*.[ch] | perl engine/guest/notices.pl native/slirp/lib/upstream > $out/libslirp/NOTICES.txt
