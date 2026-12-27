// The app's device servers against allowed and hostile clients, on the Mac: npm run test:native
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import net from 'node:net';
import { after, before, test } from 'node:test';
import { startDevices } from './native/host.mjs';

const { ws: WebSocket } = createRequire(createRequire(import.meta.url).resolve('@playwright/test'))('playwright-core/lib/utilsBundle');
const ORIGIN = 'http://127.0.0.1:50000';
let host;
before(async () => { host = await startDevices(ORIGIN, 'thread'); });
after(() => host?.kill());

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function open(service, { origin = ORIGIN, protocols = ['binary', `bigos.${host.token}`] } = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${host.ports[service]}/`, protocols, { origin });
  ws.received = [];
  ws.on('message', (d) => ws.received.push(d));
  ws.closed = new Promise((r) => ws.on('close', r));
  return new Promise((resolve, reject) => { ws.on('open', () => resolve(ws)); ws.on('error', reject); });
}
async function reply(ws, count = 1, ms = 5000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(5)) if (ws.received.length >= count) return ws.received.at(-1);
  throw new Error('no reply');
}
async function closes(ws, ms = 3000) {
  assert.notEqual(await Promise.race([ws.closed, sleep(ms).then(() => 'open')]), 'open');
}

test('the page connects and exchanges bytes', async () => {
  const ws = await open('one');
  assert.equal(ws.protocol, 'binary');
  await host.event('connected', 'one');
  const data = Buffer.from(Array.from({ length: 60_000 }, (_, i) => i * 7));
  ws.send(data);
  assert.deepEqual(await reply(ws), data);
  ws.close();
  await host.event('disconnected', 'one');
});

test('wrong or missing tokens and origins are refused before the upgrade', async () => {
  const good = `bigos.${host.token}`, other = good.slice(0, -1) + (good.endsWith('0') ? '1' : '0');
  for (const options of [
    { protocols: [] }, { protocols: ['binary'] }, { protocols: ['binary', other] }, { protocols: ['binary', good.slice(0, -1)] },
    { protocols: ['binary', `${good}0`] }, { protocols: [good] }, { protocols: ['binary', other, good] },
    { origin: undefined }, { origin: 'http://127.0.0.1:50001' }, { origin: 'http://localhost:50000' }, { origin: 'null' }, { origin: `${ORIGIN}/` },
  ]) {
    const o = 'origin' in options && options.origin === undefined ? { origin: '' } : options;
    await assert.rejects(open('one', o), /400|hang up|ECONNRESET/, JSON.stringify(Object.keys(options)));
  }
  assert.equal(host.events.filter((e) => e.event === 'connected').length, 0);
});

test('a refused client that sends frames anyway reaches nothing', async () => {
  const socket = net.connect(host.ports.one, '127.0.0.1');
  let text = '';
  socket.on('data', (d) => { text += d.toString('latin1'); }); socket.on('error', () => {});
  socket.write(['GET / HTTP/1.1', `Host: 127.0.0.1:${host.ports.one}`, 'Upgrade: websocket', 'Connection: Upgrade', 'Sec-WebSocket-Version: 13',
    'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==', `Origin: ${ORIGIN}`, 'Sec-WebSocket-Protocol: binary, bigos.00', '', ''].join('\r\n'));
  const frame = Buffer.concat([Buffer.from([0x82, 0x85, 0, 0, 0, 0]), Buffer.from('hello')]);
  socket.write(frame);
  await sleep(300);
  if (!socket.destroyed) socket.write(frame);
  await sleep(300);
  assert.match(text, /^HTTP\/1\.1 400/);
  assert.doesNotMatch(text, /hello/);
  assert.equal(host.events.filter((e) => e.event === 'connected').length, 0);
  assert.ok(socket.destroyed || socket.readableEnded, 'still connected');
});

test('silent connections do not keep the page out', async () => {
  const idle = Array.from({ length: 20 }, () => net.connect(host.ports.one, '127.0.0.1').on('error', () => {}));
  await sleep(300);
  // At most 8 handshakes wait at once. They end after 10 s.
  let ws;
  for (const end = Date.now() + 14_000; !ws && Date.now() < end; await sleep(500)) ws = await open('one').catch(() => null);
  assert.ok(ws);
  await host.event('connected', 'one');
  ws.close(); idle.forEach((s) => s.destroy());
  await host.event('disconnected', 'one');
});

test('a new connection replaces the old one', async () => {
  const a = await open('one'), b = await open('one');
  await closes(a);
  b.send('still here');
  await sleep(0);
  await host.event('connected', 'one'); await host.event('disconnected', 'one'); await host.event('connected', 'one');
  await closes(b); // Text frames are not allowed.
  await host.event('disconnected', 'one');
});

test('oversized messages and protocol violations close the connection', async () => {
  for (const data of [Buffer.alloc(64 * 1024 + 1), Buffer.from('violate')]) {
    const ws = await open('one');
    ws.on('error', () => {});
    ws.send(data);
    await closes(ws);
    await host.event('connected', 'one'); await host.event('disconnected', 'one');
  }
});

test('a service can pause its input, and a busy one does not hold up another', async () => {
  const [one, two] = await Promise.all([open('one'), open('two')]);
  let from = Date.now();
  one.send(Buffer.from('hold')); one.send(Buffer.from('later'));
  await reply(one, 1);
  assert.ok(Date.now() - from < 500);
  await reply(one, 2);
  assert.ok(Date.now() - from >= 950, 'input was not paused');
  from = Date.now();
  one.send(Buffer.from('block'));
  await sleep(50);
  two.send(Buffer.from('quick'));
  await reply(two);
  assert.ok(Date.now() - from < 500, 'held up by the other service');
  await reply(one, 3);
  one.close(); two.close();
  for (const s of ['one', 'two']) { await host.event('connected', s); await host.event('disconnected', s); }
});

test('control negotiates in any split and refuses malformed lines', async () => {
  const ws = await open('control');
  for (const c of '{"QMP": {"version": {}}}\r\n') ws.send(Buffer.from(c));
  assert.equal(JSON.parse(await reply(ws)).execute, 'qmp_capabilities');
  ws.send(Buffer.from('{"return": {}, "id": "qmp_capabilities"}\n{"event": "RESUME"}\n'));
  assert.equal(JSON.parse(await reply(ws, 2)).execute, 'query-status');
  ws.send(Buffer.from('{"return": {"status": "running"}, "id": "query-status"}\n'));
  assert.equal((await host.event('status')).status, 'running');
  ws.send(Buffer.from('nonsense\n'));
  await closes(ws);
});

test('after suspension, the same ports and token work again', async () => {
  const ws = await open('one');
  await host.event('connected', 'one');
  host.command('suspend'); await host.event('suspended');
  await closes(ws);
  await host.event('disconnected', 'one');
  await assert.rejects(open('one'));
  host.command('recover'); await host.event('recovered');
  const again = await open('one');
  await host.event('connected', 'one');
  // With everything intact, recovering changes nothing.
  host.command('recover'); await host.event('recovered');
  again.send(Buffer.from('hi'));
  assert.equal(String(await reply(again)), 'hi');
});

test('stopping closes connections, then services, without data races', async () => {
  const { code, signal, errors } = await host.finish();
  assert.deepEqual({ code, signal }, { code: 0, signal: null }, errors);
  assert.doesNotMatch(errors, /ThreadSanitizer/);
  await host.event('disconnected', 'one'); await host.event('stopped', 'one'); await host.event('stopped', 'two'); await host.event('done');
});
