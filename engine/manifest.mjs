// Lists the engine artifacts with sizes and hashes, plus the inputs they came from.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import './memory.mjs';

const sha256 = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
const list = (dir, skip = []) => readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile() && !skip.includes(e.name))
  .map((e) => `${e.parentPath}/${e.name}`).sort();

const out = 'web/engine';
const manifest = {
  maxHeapMiB: 1280,
  pins: Object.fromEntries(readFileSync('engine/pins.env', 'utf8').split('\n')
    .filter((l) => l && !l.startsWith('#')).map((l) => l.split(/=(.*)/).slice(0, 2))),
  patches: Object.fromEntries(list('engine/patches').filter((p) => p.endsWith('.patch')).map((p) => [p.split('/').pop(), sha256(p)])),
  files: Object.fromEntries(list(out, ['manifest.json', '.DS_Store']).map((p) => {
    const data = readFileSync(p);
    return [p.slice(out.length + 1), { bytes: data.length, sha256: sha256(p) }];
  })),
};
writeFileSync(`${out}/manifest.json`, JSON.stringify(manifest, null, 2) + '\n');
for (const [name, f] of Object.entries(manifest.files)) console.log(`${(f.bytes / 2 ** 20).toFixed(1).padStart(7)} MiB  ${name}`);
