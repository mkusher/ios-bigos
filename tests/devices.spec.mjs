// The real engine against the app's real device servers, both on the Mac: npm run test:devices
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { expect, test } from '@playwright/test';
import { serveDisk } from './nbd.mjs';
import { startDevices } from './native/host.mjs';
import { VM } from './vm.mjs';

test('QEMU connects with the token, and again after a suspension', async ({ page, baseURL }) => {
  const host = await startDevices(new URL(baseURL).origin);
  try {
    const vm = new VM(page);
    const control = { port: host.ports.control };
    await vm.boot({ token: host.token, control });
    expect((await host.event('status')).status).toBe('running');
    expect(await vm.run('echo alive')).toBe('alive');

    for (let round = 0; round < 3; round++) {
      host.command('suspend'); await host.event('suspended');
      expect(await vm.run('echo without devices')).toBe('without devices');
      host.command('recover'); await host.event('recovered');
      expect((await host.event('status', undefined, 20_000)).status).toBe('running');
    }
    expect(await vm.run('uname -m')).toBe('x86_64');
    console.log('content process MiB', vm.memory());
  } finally { host.kill(); }
});

test('without the right token QEMU gets no connection, and the guest still boots', async ({ page, baseURL }) => {
  const host = await startDevices(new URL(baseURL).origin);
  try {
    const vm = new VM(page);
    await vm.boot({ token: '0'.repeat(64), control: { port: host.ports.control } });
    expect(await vm.run('echo alive')).toBe('alive');
    expect(host.events.filter((e) => e.event === 'status')).toEqual([]);
  } finally { host.kill(); }
});

const NETWORK = { mac: '52:54:00:12:34:56' };
async function online(page, baseURL, settings) {
  const host = await startDevices(new URL(baseURL).origin, '', { mode: 'nat', forwards: [], ...settings });
  const vm = new VM(page);
  await vm.boot({ token: host.token, control: { port: host.ports.control }, network: { ...NETWORK, port: host.ports.net } });
  await vm.run('for i in $(seq 100); do grep -q nameserver /etc/resolv.conf 2>/dev/null && break; sleep 0.2; done');
  return { host, vm };
}

test('the guest gets an address and reaches the internet', async ({ page, baseURL }) => {
  const { host, vm } = await online(page, baseURL);
  try {
    expect(await vm.run('ifconfig eth0')).toMatch(/HWaddr 52:54:00:12:34:56[^]*inet addr:10\.0\.2\.15 .*Mask:255\.255\.255\.0/);
    expect(await vm.run('route -n')).toMatch(/^0\.0\.0\.0 +10\.0\.2\.2 /m);
    expect(await vm.run('ping -c 3 10.0.2.2')).toContain(' 0% packet loss');
    expect(await vm.run('ping -c 3 1.1.1.1')).toMatch(/ (0|33)% packet loss/);
    expect(await vm.run('nslookup example.com')).toMatch(/Name:\s+example\.com/);
    expect(await vm.run('wget -q -O - http://example.com | grep -c "Example Domain"')).toMatch(/^[1-9]$/m);
    expect(await vm.run('wget -q -O - https://example.com 2>/dev/null | grep -c "Example Domain"', 300_000)).toMatch(/^[1-9]$/m);
  } finally { host.kill(); }
});

test('the guest cannot reach this Mac’s loopback, and forwards reach the guest', async ({ page, baseURL }) => {
  const secret = createServer((_, r) => r.end('SECRET')).listen(0, '127.0.0.1');
  await once(secret, 'listening');
  const { host, vm } = await online(page, baseURL, { forwards: [{ transport: 'tcp', hostPort: 18480, guestPort: 80, lan: false }] });
  try {
    const { port } = secret.address();
    for (const to of [`10.0.2.2:${port}`, `127.0.0.1:${port}`, `10.0.2.2:${new URL(baseURL).port}`, `10.0.2.3:${port}`]) {
      expect(await vm.run(`wget -q -T 5 -O - http://${to}/ 2>&1 | grep -c "SECRET\\|html"`), to).toBe('0');
    }
    await vm.run('mkdir -p /tmp/www; echo hello from the guest > /tmp/www/index.html; httpd -h /tmp/www');
    const get = async () => (await fetch('http://127.0.0.1:18480/')).text();
    expect(await get()).toBe('hello from the guest\n');
    // N10: new connections work after a suspension, in both directions.
    host.command('suspend'); await host.event('suspended'); host.command('recover'); await host.event('recovered');
    await expect.poll(() => vm.run('ping -c 1 -W 2 10.0.2.2 | grep -c "0% packet loss"'), { timeout: 30_000 }).toBe('1');
    expect(await get()).toBe('hello from the guest\n');
  } finally { host.kill(); secret.close(); }
});

test('downloads are correct and do not fill the page', async ({ page, baseURL }) => {
  const mib = Number(process.env.DOWNLOAD_MIB ?? 20);
  const address = Object.values(networkInterfaces()).flat().find((i) => i.family === 'IPv4' && !i.internal)?.address;
  test.skip(!address, 'no network');
  const data = randomBytes(mib * 2 ** 20);
  const source = createServer((_, r) => r.end(data)).listen(0, address);
  await once(source, 'listening');
  const { host, vm } = await online(page, baseURL);
  try {
    const url = `http://${address}:${source.address().port}/`, before = vm.memory().now, t0 = Date.now();
    await vm.run(`wget -q -O /dev/null ${url}`, 600_000);
    const seconds = (Date.now() - t0) / 1000, after = vm.memory().now;
    console.log({ mib, 'MB/s': (data.length / 1e6 / seconds).toFixed(2), before, after, drops: await page.evaluate(() => bigos.networkDrops) });
    expect(await vm.run(`wget -q -O - ${url} | sha256sum`, 600_000)).toContain(createHash('sha256').update(data).digest('hex'));
    expect(after - before).toBeLessThan(150);

    expect(await vm.run('echo still here')).toBe('still here');
  } finally { host.kill(); source.close(); }
});

// Linux spreads large reads over many buffers. Emscripten's recvmsg once wrote all but the first to the wrong address
// (engine/toolchain.sed), which overwrote guest memory.
test('large disk reads and writes arrive intact', async ({ page }) => {
  const data = randomBytes(32 * 2 ** 20), sum = (b) => createHash('sha256').update(b).digest('hex');
  const before = sum(data), disk = await serveDisk(data);
  try {
    const vm = new VM(page);
    await vm.boot({ token: '0'.repeat(64), disks: [{ id: 'data', port: disk.port, readOnly: false, kind: 'disk' }] });
    expect(await vm.run('sha256sum /dev/vdb', 120_000)).toContain(before);
    await vm.run('dd if=/dev/vdb of=/dev/vdb bs=1M count=8 skip=8 conv=fsync', 120_000);
    expect(sum(data.subarray(0, 8 * 2 ** 20))).toBe(sum(data.subarray(8 * 2 ** 20, 16 * 2 ** 20)));
    await vm.run('echo 3 > /proc/sys/vm/drop_caches');
    expect(await vm.run('sha256sum /dev/vdb', 120_000)).toContain(sum(data));
  } finally { disk.close(); }
});
