// Isolate guest compatibility from the storage work: use a disposable MEMFS copy.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { once } from 'node:events';
import { webkit } from '@playwright/test';

const disk = readFileSync(process.argv[2]);
assert.equal(disk.length, 21692416);
assert.equal(createHash('sha256').update(disk).digest('hex'),
  '7d6355852aeb6dbcd191bcda7cd74f1536cfe5cbf8a10495a7283a8396e4b75b');
assert.equal(disk.readUInt32BE(), 0x514649fb);
let controller = readFileSync('web/controller.js', 'utf8');
for (const [from, to] of [
  ["'-kernel', '/kernel.img',", ''],
  ["'-append', 'console=ttyS0 root=/dev/vda rw loglevel=7 panic=-1',", "'-boot', 'c',"],
  ['if=virtio,format=raw,file=/rootfs.bin', 'if=virtio,format=qcow2,file=/rootfs.bin'],
]) {
  assert.ok(controller.includes(from), `controller changed: ${from}`);
  controller = controller.replace(from, to);
}
const browser = await webkit.launch();
const server = spawn(process.execPath, ['tests/server.mjs'], {
  env: { ...process.env, PORT: '8095' }, stdio: ['ignore', 'pipe', 'inherit'],
});
try {
  await Promise.race([once(server.stdout, 'data'), once(server, 'exit').then(() => {
    throw new Error('test server exited');
  })]);
  const page = await browser.newPage();
  page.on('console', m => console.log(m.text()));
  page.on('pageerror', console.error);
  await page.route('**/controller.js', r => r.fulfill({ contentType: 'text/javascript', body: controller }));
  await page.route('**/engine/rootfs.bin', r => r.fulfill({ body: disk }));
  await page.goto('http://127.0.0.1:8095/');
  const start = Date.now();
  await page.evaluate(() => window.bigos.start({ memoryMiB: 192, jit: { maxInstances: 3000, threshold: 1500 } }));
  try {
    await page.waitForFunction(() => /login: ?$/.test(window.bigos.output), null, { timeout: 420000, polling: 250 });
    console.log(`Serial login in ${Math.round((Date.now() - start) / 1000)} s`);
  } finally {
    console.log(await page.evaluate(() => window.bigos.output.slice(-1500)));
  }
} finally {
  server.kill();
  await browser.close();
}
