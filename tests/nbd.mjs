// A minimal NBD server over WebSockets, for engine tests that need a disk with known contents. Accepts anyone.
import { createRequire } from 'node:module';
const { wsServer: WebSocketServer } = createRequire(createRequire(import.meta.url).resolve('@playwright/test'))('playwright-core/lib/utilsBundle');

const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; };

/** Serves `data` as a writable disk on a free port of the loopback interface. */
export async function serveDisk(data) {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0, handleProtocols: () => 'binary' });
  server.on('connection', (ws) => {
    let input = Buffer.alloc(0), phase = 'flags';
    ws.send(Buffer.concat([Buffer.from('NBDMAGICIHAVEOPT'), u16(3)]));
    ws.on('message', (message) => {
      input = Buffer.concat([input, message]);
      for (;;) {
        if (phase === 'flags') {
          if (input.length < 4) return;
          input = input.subarray(4); phase = 'options';
        } else if (phase === 'options') {
          if (input.length < 16 || input.length < 16 + input.readUInt32BE(12)) return;
          const option = input.readUInt32BE(8);
          input = input.subarray(16 + input.readUInt32BE(12));
          const reply = (type, body = Buffer.alloc(0)) => ws.send(Buffer.concat([u64(0x3e889045565a9n), u32(option), u32(type), u32(body.length), body]));
          if (option === 6 || option === 7) { // INFO, GO
            reply(3, Buffer.concat([u16(0), u64(data.length), u16(1 | 4 | 8)])); // HAS_FLAGS, FLUSH, FUA
            reply(1);
            if (option === 7) phase = 'requests';
          } else if (option === 2) return ws.close();
          else reply(0x80000001);
        } else {
          if (input.length < 28) return;
          const type = input.readUInt16BE(6), offset = Number(input.readBigUInt64BE(16)), length = input.readUInt32BE(24);
          if (type === 2) return ws.close();
          const size = 28 + (type === 1 ? length : 0);
          if (input.length < size) return;
          const ok = type === 3 || (type < 2 && offset + length <= data.length);
          if (ok && type === 1) input.copy(data, offset, 28, size);
          const reply = [u32(0x67446698), u32(ok ? 0 : 22), input.subarray(8, 16), ...(ok && type === 0 ? [data.subarray(offset, offset + length)] : [])];
          input = input.subarray(size);
          ws.send(Buffer.concat(reply));
        }
      }
    });
  });
  await new Promise((r) => server.once('listening', r));
  return { port: server.address().port, close: () => { for (const c of server.clients) c.terminate(); server.close(); } };
}
