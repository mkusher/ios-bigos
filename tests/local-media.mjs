// node tests/local-media.mjs [path/to/alpine-virt.iso or path/to/cirros.img]
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { on, once } from 'node:events';
import { tmpdir } from 'node:os';
import { webkit } from '@playwright/test';

const dir = mkdtempSync(`${tmpdir()}/bigos-`);
const port = process.env.PORT ?? '8105';
const origin = `http://127.0.0.1:${port}`;
const check = !process.argv[2], raw = process.argv[2] === '--raw';
const install = process.argv[2] === '--install';
const source = raw ? `${dir}/test.raw` : install ? `${dir}/boot.iso` : process.argv[2] ?? `${dir}/test.iso`;
if (raw || install) {
  // BIOS boot sector: write sector 1 to sector 2 via INT 13h, then signal on COM1.
  const image = Buffer.alloc(1024 * 1024);
  image.set([0x31, 0xc0, 0x8e, 0xc0, 0xbb, 0, 0x7c, 0xb8, 1, 3,
    0xb9, 2, 0, 0xb6, 0, 0xcd, 0x13, 0x72, 0xfe, 0xba, 0xf8, 3]);
  let at = 22;
  for (const byte of Buffer.from('WRITTEN')) {
    image.set([0xb0, byte, 0xee], at);
    at += 3;
  }
  image.set([0xeb, 0xfe], at);
  image.set([0x55, 0xaa], 510);
  if (install) {
    // Load the second 512 bytes as well. Write that boot sector to the first hard disk.
    const boot = Buffer.alloc(2048);
    boot.set([0x31, 0xc0, 0x8e, 0xc0, 0xbb, 0, 0x7e, 0xb8, 1, 3,
      0xb9, 1, 0, 0xba, 0x80, 0, 0xcd, 0x13, 0x72, 0xfe, 0xba, 0xf8, 3,
      0xb0, 0x4f, 0xee, 0xb0, 0x4b, 0xee, 0xeb, 0xfe]);
    boot.set(image.subarray(0, 512), 512);
    mkdirSync(`${dir}/cd`);
    writeFileSync(`${dir}/cd/boot.bin`, boot);
    execFileSync('hdiutil', ['makehybrid', '-quiet', '-iso', '-no-emul-boot', '-eltorito-boot',
      `${dir}/cd/boot.bin`, '-o', source, `${dir}/cd`]);
  } else writeFileSync(source, image);
}
if (check) {
  const iso = Buffer.alloc(40960);
  iso.write('CD001', 32769);
  writeFileSync(source, iso);
}

async function checkDisk({ port, id, readOnly }, token) {
  const { ws: Socket } = createRequire(createRequire(import.meta.url).resolve('@playwright/test'))('playwright-core/lib/utilsBundle');
  const ws = new Socket(`ws://127.0.0.1:${port}`, ['binary', `bigos.${token}`], { origin });
  const replies = on(ws, 'message', { signal: AbortSignal.timeout(10000) });
  const read = async () => (await replies.next()).value[0];
  try {
    assert.equal((await read()).toString('ascii', 0, 8), 'NBDMAGIC');
    const go = Buffer.alloc(26 + id.length);
    go.writeUInt32BE(3); go.write('IHAVEOPT', 4); go.writeUInt32BE(7, 12);
    go.writeUInt32BE(id.length + 6, 16); go.writeUInt32BE(id.length, 20); go.write(id, 24);
    ws.send(go.subarray(0, 7)); ws.send(go.subarray(7));
    assert.equal((await read()).readUInt32BE(12), 3);
    assert.equal((await read()).readUInt32BE(12), 1);
    const request = async (op, offset, expected) => {
      const h = Buffer.alloc(28);
      h.writeUInt32BE(0x25609513); h.writeUInt16BE(op, 6);
      h.writeBigUInt64BE(offset, 16); h.writeUInt32BE(op === 3 ? 0 : 512, 24);
      ws.send(h);
      if (op === 1) ws.send(Buffer.alloc(512, 123));
      const reply = await read();
      assert.equal(reply.readUInt32BE(4), expected);
      return reply.subarray(16);
    };
    await request(1, 0n, readOnly ? 1 : 0);
    if (!readOnly) await request(3, 0n, 0);
    assert.deepEqual(await request(0, 0n, 0), Buffer.alloc(512, readOnly ? 0 : 123));
    await request(0, 0xffffffffffffffffn, 22);
  } finally { ws.close(); }
}
let host, server, browser;
try {
  execFileSync('swiftc', ['-O', ...['LoopbackListener', 'Devices/DeviceServer', 'Network/NetworkSettings', 'VMLibrary', 'LocalMedia', 'LocalMediaDisk']
    .map(name => `app/Bigos/${name}.swift`), 'tests/local-media.swift', '-o', `${dir}/host`]);
  if (!check) {
    server = spawn(process.execPath, ['tests/server.mjs'], { env: { ...process.env, PORT: port } });
    await Promise.race([once(server.stdout, 'data'), once(server, 'exit').then(() => { throw Error('server failed'); })]);
  }
  host = spawn(`${dir}/host`, [dir, source, origin], { stdio: ['pipe', 'pipe', 'inherit'] });
  const [line] = await Promise.race([once(host.stdout, 'data'), once(host, 'exit').then(() => { throw Error('import failed'); })]);
  const config = JSON.parse(line);
  if (check) {
    for (const disk of config.disks) await checkDisk(disk, config.token);
    assert.equal(readFileSync(source)[0], 0);
    console.log('Disk write, flush, read, bounds and ISO protection passed');
  } else {
    const iso = config.disks.length === 2;
    config.memoryMiB = 192;
    config.boot = iso ? { order: ['cdrom', 'disk'], script: [{ expect: 'boot:', send: 'virt console=ttyS0,115200\r' }] }
      : { order: ['disk'] };
    browser = await webkit.launch();
    const page = await browser.newPage();
    page.on('console', m => console.log(m.text()));
    await page.goto(origin);
    await page.evaluate(c => window.bigos.start(c), config);
    try {
      if (install) {
        await page.waitForFunction(() => window.bigos.output.endsWith('OK'), null, { timeout: 30000 });
        await page.reload();
        config.disks = config.disks.filter(d => d.kind === 'disk');
        config.boot = { order: ['disk'] };
        await page.evaluate(c => window.bigos.start(c), config);
        await page.waitForFunction(() => window.bigos.output.includes('WRITTEN'), null, { timeout: 30000 });
        console.log('ISO boot, install and disk-only reboot passed');
      } else if (raw) {
        await page.waitForFunction(() => window.bigos.output.includes('WRITTEN'), null, { timeout: 30000 });
        const disk = readFileSync(`${dir}/disk.raw`);
        assert.deepEqual(disk.subarray(512, 1024), disk.subarray(0, 512));
        assert.equal(readFileSync(source)[512], 0);
        console.log('Raw BIOS boot and guest disk write passed');
      } else {
        await page.waitForFunction(() => /login: ?$/.test(window.bigos.output), null, { polling: 500, timeout: 600000 });
        console.log('Serial login reached');
      }
    } finally { console.log(await page.evaluate(() => window.bigos.output.slice(-1000))); }
  }
} finally {
  await browser?.close();
  server?.kill();
  host?.stdin.end();
  if (host && host.exitCode === null && !host.signalCode) await once(host, 'exit');
  rmSync(dir, { recursive: true, force: true });
}
