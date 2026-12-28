// The app's network service against a hostile guest, on the Mac. Part of npm run test:native.
//   FUZZ_SECONDS=600 node --test tests/native-net.mjs      longer fuzzing
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import net from 'node:net';
import { networkInterfaces } from 'node:os';
import { after, test } from 'node:test';
import { startDevices } from './native/host.mjs';
import { DNS, GUEST, HOST, arp, ethernet, ipv4, isTcp, packed, ping, tcp, tcpFlags, udp, unpack } from './native/frames.mjs';

const { ws: WebSocket } = createRequire(createRequire(import.meta.url).resolve('@playwright/test'))('playwright-core/lib/utilsBundle');
const ORIGIN = 'http://127.0.0.1:50000';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hosts = [];
after(() => hosts.forEach((h) => { h.kill(); if (h.errors()) console.log(h.errors().slice(0, 4000)); }));

async function start(settings, sanitize = 'address') {
  const host = await startDevices(ORIGIN, sanitize, { mode: 'nat', forwards: [], ...settings });
  hosts.push(host);
  return host;
}
async function guest(host) {
  const ws = new WebSocket(`ws://127.0.0.1:${host.ports.net}/`, ['binary', `bigos.${host.token}`], { origin: ORIGIN });
  ws.frames = [];
  ws.on('message', (d) => ws.frames.push(...unpack(d)));
  ws.on('error', () => {});
  ws.closed = new Promise((r) => ws.on('close', () => r('closed')));
  await once(ws, 'open');
  ws.put = (...frames) => ws.send(packed(...frames));
  ws.wait = async (check, ms = 3000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(5)) { const f = ws.frames.find(check); if (f) return f; }
    throw new Error(`no such frame among ${ws.frames.length}`);
  };
  ws.put(arp());
  await ws.wait((f) => f.readUInt16BE(12) === 0x806);
  return ws;
}
async function counters(host) { host.command('counters'); return host.event('counters'); }
async function listener(address) {
  const server = net.createServer((s) => { server.seen++; s.on('error', () => {}); s.on('data', (d) => s.write(d)); });
  server.seen = 0;
  await new Promise((r) => server.listen(0, address, r));
  return server;
}
const ownAddress = Object.values(networkInterfaces()).flat().find((i) => i.family === 'IPv4' && !i.internal)?.address;

test('the gateway answers ping, and DHCP offers the documented addresses', async () => {
  const host = await start(), ws = await guest(host);
  ws.put(ping(HOST));
  await ws.wait((f) => f[23] === 1 && f[34] === 0);
  const discover = Buffer.alloc(300);
  discover.set([1, 1, 6, 0, 1, 2, 3, 4]); discover.set(Buffer.from('525400123456', 'hex'), 28);
  discover.set([0x63, 0x82, 0x53, 0x63, 53, 1, 1, 255], 236);
  ws.put(udp('255.255.255.255', 67, discover, 68));
  const offer = await ws.wait((f) => f[23] === 17 && f.readUInt16BE(36) === 68);
  assert.deepEqual([...offer.subarray(42 + 16, 42 + 20)], [10, 0, 2, 15]);
  assert.ok(offer.includes(Buffer.from([3, 4, 10, 0, 2, 2])), 'router');
  assert.ok(offer.includes(Buffer.from([6, 4, 10, 0, 2, 3])), 'DNS');
  ws.close();
});

test('nothing listening on this device can be reached from the guest', async (t) => {
  const host = await start(), ws = await guest(host);
  const local = await listener('127.0.0.1'), { port } = local.address();
  const datagrams = createSocket('udp4'); let received = 0;
  datagrams.on('message', () => { received++; });
  await new Promise((r) => datagrams.bind(0, '127.0.0.1', r));
  const targets = [HOST, DNS, '127.0.0.1', '127.0.0.2', '127.255.255.254', '0.0.0.0', '0.0.0.1', '255.255.255.255', '10.0.2.255', '10.0.2.4', GUEST];
  let from = 41000;
  for (const to of targets) {
    ws.put(tcp(to, port, { from: from++ }), udp(to, datagrams.address().port, Buffer.from('x'), from++));
    ws.put(ipv4(17, to, Buffer.concat([udp(to, datagrams.address().port, Buffer.alloc(16), from++).subarray(34)]), { fragment: 0x2000, id: from }));
  }
  // The device servers themselves, which hold the user's disks.
  for (const p of Object.values(host.ports)) ws.put(tcp(HOST, p, { from: from++ }), tcp('127.0.0.1', p, { from: from++ }));
  await sleep(1500);
  assert.equal(local.seen, 0); assert.equal(received, 0);
  assert.equal(ws.frames.filter((f) => isTcp(f) && (tcpFlags(f) & 0x12) === 0x12).length, 0, 'a connection was accepted');

  // The same frames do reach a listener that is open to the network, so the test above means something.
  if (!ownAddress) return t.diagnostic('no network: positive check skipped');
  const open = await listener('0.0.0.0');
  ws.put(tcp(ownAddress, open.address().port, { from: 45000 }));
  await ws.wait((f) => isTcp(f) && (tcpFlags(f) & 0x12) === 0x12);
  for (let i = 0; i < 100 && !open.seen; i++) await sleep(10);
  assert.equal(open.seen, 1);
  for (const s of [local, open]) s.close();
  datagrams.close(); ws.close();
});

test('isolated mode reaches nothing outside', async (t) => {
  if (!ownAddress) return t.skip('no network');
  const host = await start({ mode: 'isolated' }), ws = await guest(host), open = await listener('0.0.0.0');
  ws.put(tcp(ownAddress, open.address().port), ping(ownAddress), udp(DNS, 53, Buffer.alloc(20)));
  ws.put(ping(HOST));
  await ws.wait((f) => f[23] === 1 && f[34] === 0);
  await sleep(500);
  assert.equal(open.seen, 0);
  open.close(); ws.close();
});

test('forwards listen where they should, one that fails does not matter, and they return after suspension', async () => {
  const taken = await listener('127.0.0.1');
  const free = await listener('127.0.0.1'), port = free.address().port; free.close(); await once(free, 'close');
  const forward = { transport: 'tcp', guestPort: 80, lan: false };
  const host = await start({ forwards: [{ ...forward, hostPort: taken.address().port }, { ...forward, hostPort: port }] });
  assert.equal(host.problems.length, 1);
  assert.match(host.problems[0], new RegExp(`^Port ${taken.address().port} could not be forwarded: Address already in use`));
  const knock = async () => {
    const ws = await guest(host);
    const client = net.connect(port, '127.0.0.1').on('error', () => {});
    const syn = await ws.wait((f) => isTcp(f) && tcpFlags(f) === 2);
    assert.equal(syn.readUInt16BE(36), 80);
    client.destroy(); ws.close(); await ws.closed;
  };
  await knock();
  host.command('suspend'); await host.event('suspended'); host.command('recover'); await host.event('recovered');
  await knock();
  if (ownAddress) await assert.rejects(new Promise((r, j) => net.connect(port, ownAddress).on('connect', r).on('error', j)));
  taken.close();
});

test('bad frame lengths close the connection', async () => {
  const host = await start();
  for (const n of [0, 13, 65_551, 0xffffffff]) {
    const ws = await guest(host), b = Buffer.alloc(18); b.writeUInt32BE(n);
    ws.send(b);
    assert.equal(await Promise.race([ws.closed, sleep(3000)]), 'closed', String(n));
  }
  // Any split and several frames at once are fine.
  const ws = await guest(host), bytes = packed(ping(HOST, 1), ping(HOST, 2), ping(HOST, 3));
  for (const b of bytes) ws.send(Buffer.from([b]));
  for (const id of [1, 2, 3]) await ws.wait((f) => f[23] === 1 && f[34] === 0 && f[39] === id);
  ws.close();
});

test('data received before the other side resets the connection still arrives, and then the reset', async (t) => {
  if (!ownAddress) return t.skip('no network');
  const data = randomBytes(50_000);
  const server = net.createServer((s) => { s.on('error', () => {}); s.write(data); setTimeout(() => s.resetAndDestroy(), 500); });
  await new Promise((r) => server.listen(0, ownAddress, r));
  const host = await start(), ws = await guest(host), { port } = server.address();
  ws.put(tcp(ownAddress, port));
  const synAck = await ws.wait((f) => isTcp(f) && tcpFlags(f) === 0x12), first = synAck.readUInt32BE(38) + 1;
  const ack = (n) => ws.put(tcp(ownAddress, port, { seq: 1001, ack: first + n, flags: 0x10 }));
  ack(0);
  await sleep(1000); // The reset has happened, and we have confirmed nothing.
  const got = Buffer.alloc(data.length);
  let length = 0, reset = false;
  for (const end = Date.now() + 10_000; !reset && Date.now() < end; await sleep(2)) {
    for (const f of ws.frames.splice(0).filter(isTcp)) {
      if (tcpFlags(f) & 4) { reset = true; continue; }
      const at = (f.readUInt32BE(38) - first) >>> 0, body = f.subarray(34 + (f[46] >> 4) * 4, 14 + f.readUInt16BE(16));
      if (at === length) { body.copy(got, at); length += body.length; }
    }
    if (!reset) ack(length);
  }
  assert.equal(length, data.length);
  assert.ok(got.equals(data)); assert.ok(reset, 'no reset');
  server.close(); ws.close();
});

test('the number of connections is limited', async (t) => {
  if (!ownAddress) return t.skip('no network');
  const host = await start(), ws = await guest(host), open = await listener('0.0.0.0');
  for (let i = 0; i < 1000; i++) { ws.put(tcp(ownAddress, open.address().port, { from: 20000 + i })); if (i % 50 === 0) await sleep(10); }
  await sleep(1000);
  const c = await counters(host);
  assert.ok(c.connections > 400 && c.connections <= 512, JSON.stringify(c));
  assert.ok(open.seen <= 512);
  ws.put(ping(HOST));
  await ws.wait((f) => f[23] === 1 && f[34] === 0);
  open.close(); ws.close();
});

test('a guest that stops reading loses frames instead of filling memory', async () => {
  const host = await start(), ws = await guest(host);
  ws._socket.pause();
  const big = ipv4(1, HOST, (() => { const p = ping(HOST).subarray(34), b = Buffer.concat([p, Buffer.alloc(1400)]); b.writeUInt16BE(0, 2);
    let s = 0; for (let i = 0; i < b.length; i += 2) s += (b[i] << 8) | (b[i + 1] ?? 0); while (s >> 16) s = (s & 0xffff) + (s >> 16); b.writeUInt16BE(~s & 0xffff, 2); return b; })());
  for (let i = 0; i < 400; i++) { ws.put(...Array(40).fill(big)); if (i % 20 === 0) await sleep(5); }
  await sleep(1000);
  const c = await counters(host);
  assert.ok(c.dropped > 1000, JSON.stringify(c));
  ws._socket.resume();
  await sleep(500); ws.frames.length = 0;
  ws.put(ping(HOST, 99));
  await ws.wait((f) => f[23] === 1 && f[39] === 99);
  // The count of unsent bytes starts again with a new connection.
  ws._socket.pause(); for (let i = 0; i < 100; i++) ws.put(...Array(40).fill(big)); await sleep(300);
  const again = await guest(host);
  again.put(ping(HOST, 98));
  await again.wait((f) => f[23] === 1 && f[39] === 98);
  again.close();
});

test('fuzzing finds nothing', { timeout: 3_600_000 }, async (t) => {
  const seconds = Number(process.env.FUZZ_SECONDS ?? 10);
  let state = Number(process.env.FUZZ_SEED ?? Date.now() % 1e9);
  t.diagnostic(`seed ${state}, ${seconds} s`);
  const random = (n) => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return Math.floor((state / 2 ** 32) * n); };
  // Isolated: whatever the frames turn into, nothing leaves this machine.
  const host = await start({ mode: 'isolated', forwards: [] });
  let ws = await guest(host), count = 0;
  const seeds = [arp(), ping(HOST), tcp(HOST, 80), tcp(HOST, 80, { flags: 0x18, seq: 1001, data: Buffer.from('GET / HTTP/1.1\r\n\r\n') }),
    udp(HOST, 67, Buffer.alloc(300, 1), 68), udp(HOST, 69, Buffer.from('\0\x01file\0octet\0blksize\x00512\0')), udp(DNS, 53, Buffer.alloc(40)),
    ipv4(17, HOST, Buffer.alloc(64), { fragment: 0x2000 }), ipv4(17, HOST, Buffer.alloc(64), { fragment: 0x2008 }), ipv4(6, HOST, Buffer.alloc(64), { fragment: 8 }),
    ethernet(0x86dd, Buffer.concat([Buffer.from('6000000000203aff', 'hex'), Buffer.alloc(64, 0xfe)])), ethernet(0x88f8, Buffer.alloc(46))];
  for (const end = Date.now() + seconds * 1000; Date.now() < end;) {
    const batch = [];
    for (let i = 0; i < 64; i++, count++) {
      let f = Buffer.from(seeds[random(seeds.length)]);
      if (random(4) === 0) f = Buffer.concat([f, Buffer.alloc(random(1500), random(256))]);
      if (random(4) === 0) f = f.subarray(0, 14 + random(f.length - 13));
      for (let n = random(6); n > 0; n--) f[12 + random(f.length - 12)] = random(256);
      if (f.length >= 34 && random(4)) { // Mostly valid headers, so that the inner layers are reached.
        f[12] = 8; f[13] = 0; f[14] = 0x45; f.writeUInt16BE(0, 24);
        if (random(4)) f.writeUInt16BE(f.length - 14, 16);
        let s = 0; for (let i = 14; i < 34; i += 2) s += f.readUInt16BE(i);
        while (s >> 16) s = (s & 0xffff) + (s >> 16);
        f.writeUInt16BE(~s & 0xffff, 24);
      }
      batch.push(f);
    }
    if (ws.readyState !== WebSocket.OPEN) throw new Error('the service closed the connection');
    ws.put(...batch); ws.frames.length = 0;
    while (ws.bufferedAmount > 1 << 20) await sleep(1);
    if (count % 6400 === 0) await sleep(1);
  }
  ws.close(); ws = await guest(host);
  ws.put(ping(HOST)); await ws.wait((f) => f[23] === 1 && f[34] === 0, 20_000);
  t.diagnostic(`${count} frames`);
  const { code, signal, errors } = await host.finish();
  assert.deepEqual({ code, signal }, { code: 0, signal: null }, errors.slice(0, 3000));
});

test('the service has no data races', async () => {
  const host = await start({ forwards: [{ transport: 'tcp', hostPort: 18_456, guestPort: 80, lan: false }] }, 'thread');
  for (let round = 0; round < 5; round++) {
    const ws = await guest(host);
    for (let i = 0; i < 200; i++) ws.put(ping(HOST), tcp(HOST, 80, { from: 30000 + i }), udp(HOST, 69, Buffer.from('x')));
    host.command('counters'); host.command('recover');
    await host.event('recovered'); await ws.wait((f) => f[23] === 1);
    ws.close();
  }
  const { code, errors } = await host.finish();
  assert.equal(code, 0, errors.slice(0, 3000));
  assert.doesNotMatch(errors, /ThreadSanitizer/);
});
