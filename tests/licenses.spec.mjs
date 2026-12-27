import { expect, test } from '@playwright/test';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkLicenses } from '../tools/check-licenses.mjs';

test('license files are complete and their links resolve', () => {
  expect(checkLicenses(), 'Run npm run engine').toEqual([]);
});

test('the license check notices missing and changed files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bigos-licenses-'));
  try {
    cpSync('web/licenses', dir, { recursive: true });
    rmSync(join(dir, 'seabios/COPYING.LESSER'));
    rmSync(join(dir, 'bigos-shell/LICENSE.qemu-patches'));
    writeFileSync(join(dir, 'libfdt/NOTICES.txt'), '');
    expect(checkLicenses(dir)).toEqual(expect.arrayContaining([
      'missing: seabios/COPYING.LESSER', 'empty: libfdt/NOTICES.txt',
      'bigos-shell/LICENSES.md: broken link LICENSE.qemu-patches',
    ]));
  } finally {
    rmSync(dir, { recursive: true });
  }
});
