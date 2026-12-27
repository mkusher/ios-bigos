// Checks a web/licenses/ directory: exactly the files in tools/licenses.txt, all with content, and no broken references.
//   node tools/check-licenses.mjs [DIR]
// After a deliberate change, refresh the inventory: (cd web/licenses && find . -type f | sed 's#^./##' | LC_ALL=C sort) > tools/licenses.txt
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const inventory = fileURLToPath(new URL('licenses.txt', import.meta.url));
// Holders whose notice the license texts alone do not carry.
const HOLDERS = {
  'qemu/NOTICES.txt': ['util/main-loop.c', 'Copyright (c) 2003-2008 Fabrice Bellard', 'tcg/wasm64.c', 'Stefan Weil'],
  'libfdt/NOTICES.txt': ['David Gibson, IBM Corporation'],
  'linux/NOTICES.txt': ['kernel/fork.c', 'Linus Torvalds'],
  'busybox/NOTICES.txt': ['Erik Andersen'],
  'vscode/LICENSE': ['Microsoft Corporation'],
  'xterm-pty/LICENSE': ['Yusuke Endoh'],
};

export function checkLicenses(dir = 'web/licenses') {
  if (!existsSync(dir)) return [`${dir} is missing`];
  const problems = [];
  const expected = readFileSync(inventory, 'utf8').split('\n').filter(Boolean);
  const actual = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => !e.isDirectory() && e.name !== '.DS_Store')
    .map((e) => relative(dir, join(e.parentPath, e.name)));
  for (const f of expected) if (!actual.includes(f)) problems.push(`missing: ${f}`);
  for (const f of actual) if (!expected.includes(f)) problems.push(`not in tools/licenses.txt: ${f}`);
  const read = (f) => (actual.includes(f) ? readFileSync(join(dir, f), 'utf8') : '');
  for (const f of actual) if (!read(f).trim()) problems.push(`empty: ${f}`);
  for (const [f, texts] of Object.entries(HOLDERS)) {
    for (const t of texts) if (!read(f).includes(t)) problems.push(`${f} lacks "${t}"`);
  }

  const doc = 'bigos-shell/LICENSES.md';
  for (const [, link] of read(doc).matchAll(/\]\(([^)#]+)/g)) {
    if (!/^https?:/.test(link) && !existsSync(join(dir, dirname(doc), link))) problems.push(`${doc}: broken link ${link}`);
  }
  // Each component directory has a row in the document's last column, and the other way round.
  const listed = [...read(doc).matchAll(/^\|.*\|([^|]+)\|$/gm)].flatMap(([, cell]) => [...cell.matchAll(/`([\w.-]+)\/`/g)].map((m) => m[1]));
  const folders = [...new Set(actual.map((f) => f.split('/')[0]))].filter((f) => f !== 'bigos-shell');
  for (const f of folders) if (!listed.includes(f)) problems.push(`${doc} does not list ${f}/`);
  for (const f of listed) if (!folders.includes(f)) problems.push(`${doc} lists ${f}/, which does not exist`);
  for (const [ref] of read('linux/COPYING').matchAll(/LICENSES\/[\w./-]+/g)) {
    if (!existsSync(join(dir, 'linux', ref))) problems.push(`linux/COPYING: broken reference ${ref}`);
  }
  return problems;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const problems = checkLicenses(process.argv[2]);
  for (const p of problems) console.error(p);
  if (!problems.length) console.log('License files are complete.');
  process.exitCode = problems.length ? 1 : 0;
}
