// Emscripten links a fixed 384 MiB shared memory. Widen only the import's
// upper bound so the page can supply larger fixed memories without growth.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';

const file = 'web/engine/qemu-system-x86_64.wasm';
const wasm = readFileSync(file);
const leb = n => {
  const bytes = [];
  while (n >= 128) { bytes.push(128 | (n & 127)); n >>>= 7; }
  return Buffer.from([...bytes, n]);
};
const pages = mib => leb(mib * 16);
const memory = maximum => Buffer.concat([
  Buffer.from('\x03env\x06memory\x02\x03'), pages(384), pages(maximum),
]);
let pos = 8;
while (pos < wasm.length) {
  const id = wasm[pos++];
  const start = pos;
  let length = 0, shift = 0;
  do {
    assert.ok(pos < wasm.length && shift < 35);
    length += (wasm[pos] & 127) * 2 ** shift;
    shift += 7;
  } while (wasm[pos++] & 128);
  const end = pos + length;
  assert.ok(end <= wasm.length);
  if (id === 2) {
    // The pinned linker emits env.memory last in the import section.
    const before = memory(384), after = memory(1280);
    if (wasm.subarray(end - after.length, end).equals(after)) break;
    assert.ok(length >= before.length && wasm.subarray(end - before.length, end).equals(before),
      'Unexpected QEMU shared memory import; check the engine link flags');
    const updated = Buffer.concat([wasm.subarray(0, start), leb(length + after.length - before.length),
      wasm.subarray(pos, end - before.length), after, wasm.subarray(end)]);
    assert.ok(WebAssembly.validate(updated), 'Invalid QEMU module after changing memory limit');
    writeFileSync(file, updated);
    break;
  }
  pos = end;
}
assert.ok(pos < wasm.length, 'QEMU memory import missing');
