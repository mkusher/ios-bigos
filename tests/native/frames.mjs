// Hand-made Ethernet frames, as a hostile guest could send them.
export const GUEST = '10.0.2.15', HOST = '10.0.2.2', DNS = '10.0.2.3';
const MAC = Buffer.from('525400123456', 'hex'), GATEWAY = Buffer.from('525500000202', 'hex'), ANYONE = Buffer.alloc(6, 255);
const ip = (s) => Buffer.from(s.split('.').map(Number));

function checksum(...parts) {
  const b = Buffer.concat(parts);
  let sum = 0;
  for (let i = 0; i < b.length; i += 2) sum += (b[i] << 8) | (b[i + 1] ?? 0);
  while (sum >> 16) sum = (sum & 0xffff) + (sum >> 16);
  return ~sum & 0xffff;
}

export const ethernet = (type, payload) => Buffer.concat([type === 0x806 ? ANYONE : GATEWAY, MAC, Buffer.from([type >> 8, type & 255]), payload]);

/** Makes the guest's address known, so that libslirp answers it. */
export const arp = (target = HOST) => ethernet(0x806, Buffer.concat([Buffer.from('0001080006040001', 'hex'), MAC, ip(GUEST), Buffer.alloc(6), ip(target)]));

export function ipv4(protocol, to, payload, { id = 1, fragment = 0x4000 } = {}) {
  const h = Buffer.alloc(20);
  h[0] = 0x45; h.writeUInt16BE(20 + payload.length, 2); h.writeUInt16BE(id, 4); h.writeUInt16BE(fragment, 6); h[8] = 64; h[9] = protocol;
  ip(GUEST).copy(h, 12); ip(to).copy(h, 16);
  h.writeUInt16BE(checksum(h), 10);
  return ethernet(0x800, Buffer.concat([h, payload]));
}

const pseudo = (protocol, to, length) => Buffer.concat([ip(GUEST), ip(to), Buffer.from([0, protocol, length >> 8, length & 255])]);

export function tcp(to, port, { from = 40000, seq = 1000, ack = 0, flags = 2, data = Buffer.alloc(0) } = {}) {
  const h = Buffer.alloc(20);
  h.writeUInt16BE(from, 0); h.writeUInt16BE(port, 2); h.writeUInt32BE(seq >>> 0, 4); h.writeUInt32BE(ack >>> 0, 8);
  h[12] = 0x50; h[13] = flags; h.writeUInt16BE(65535, 14);
  h.writeUInt16BE(checksum(pseudo(6, to, 20 + data.length), h, data), 16);
  return ipv4(6, to, Buffer.concat([h, data]));
}

export function udp(to, port, data, from = 40000) {
  const h = Buffer.alloc(8);
  h.writeUInt16BE(from, 0); h.writeUInt16BE(port, 2); h.writeUInt16BE(8 + data.length, 4);
  h.writeUInt16BE(checksum(pseudo(17, to, 8 + data.length), h, data) || 0xffff, 6);
  return ipv4(17, to, Buffer.concat([h, data]));
}

export function ping(to, id = 7) {
  const h = Buffer.concat([Buffer.from([8, 0, 0, 0, 0, id, 0, 1]), Buffer.from('bigos')]);
  h.writeUInt16BE(checksum(h), 2);
  return ipv4(1, to, h);
}

export const packed = (...frames) => Buffer.concat(frames.flatMap((f) => { const n = Buffer.alloc(4); n.writeUInt32BE(f.length); return [n, f]; }));

/** Splits what the service sent into frames. Fails if a message holds a partial one. */
export function unpack(message) {
  const frames = [];
  for (let at = 0; at < message.length;) {
    const n = message.readUInt32BE(at);
    if (at + 4 + n > message.length) throw new Error('partial frame in a message');
    frames.push(message.subarray(at + 4, at + 4 + n)); at += 4 + n;
  }
  return frames;
}
export const isTcp = (f) => f.readUInt16BE(12) === 0x800 && f[23] === 6;
export const tcpFlags = (f) => f[14 + (f[14] & 15) * 4 + 13];
