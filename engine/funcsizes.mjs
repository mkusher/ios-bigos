// Lists the largest functions in a wasm file. WebKit's optimising compiler can use gigabytes of memory on very
// large ones (WebKit bug 304810). Usage: node engine/funcsizes.mjs [file.wasm] [count]
import { readFileSync } from 'node:fs';
const [file = 'web/engine/qemu-system-x86_64.wasm', count = '20'] = process.argv.slice(2);
const b = readFileSync(file);
let p = 8;
const leb = () => { let r = 0, s = 0, x; do { x = b[p++]; r += (x & 127) * 2 ** s; s += 7; } while (x & 128); return r; };
let imports = 0; const sizes = [], names = new Map();
while (p < b.length) {
  const id = b[p++], len = leb(), end = p + len;
  if (id === 2) {
    for (let n = leb(); n > 0; n--) {
      for (let k = 0; k < 2; k++) { const l = leb(); p += l; }
      const kind = b[p++];
      if (kind === 0) { leb(); imports++; }
      else if (kind === 3) p += 2;
      else { if (kind === 1) p++; if (kind === 4) { p++; leb(); } else { const f = leb(); leb(); if (f & 1) leb(); } }
    }
  } else if (id === 10) {
    for (let n = leb(); n > 0; n--) { const l = leb(); sizes.push(l); p += l; }
  } else if (id === 0) {
    const l = leb(), name = b.toString('utf8', p, p + l); p += l;
    if (name === 'name') while (p < end) {
      const sub = b[p++], sl = leb(), se = p + sl;
      if (sub === 1) for (let n = leb(); n > 0; n--) { const i = leb(), nl = leb(); names.set(i, b.toString('utf8', p, p + nl)); p += nl; }
      p = se;
    }
  }
  p = end;
}
const sorted = sizes.map((size, i) => ({ index: i + imports, size })).sort((x, y) => y.size - x.size);
console.log(`${sizes.length} functions, ${sizes.filter((s) => s > 40000).length} over 40 KB`);
for (const f of sorted.slice(0, +count)) console.log(String(f.size).padStart(8), `#${f.index}`, names.get(f.index) ?? '');
