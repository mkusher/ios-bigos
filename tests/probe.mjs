// Exercise the shared Swift/WebKit probe on macOS, or the installed M0 app on an explicit device.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

const [, , device, bundle] = process.argv;
assert.equal(Boolean(device), Boolean(bundle), 'Pass both the device ID and installed probe bundle ID, or neither');
const command = device ? 'xcrun' : './spikes/s0-webkit-host/run.sh';
const args = device ? ['devicectl', 'device', 'process', 'launch', '--device', device,
  '--console', '--terminate-existing', bundle] : [];
const output = execFileSync(command, args, { encoding: 'utf8', timeout: 270_000 });
console.log(output);

// Probe exits successfully even when a navigation fails; require complete per-origin evidence.
const lines = output.split(/\r?\n/);
assert.ok(lines.includes('COMPLETE'), 'Probe did not complete');
for (const scheme of ['bigos', 'http']) {
  const start = lines.indexOf(`--- ${scheme}`);
  assert.ok(start >= 0, `Missing ${scheme} run`);
  const events = [];
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith('--- ')) break;
    if (line.startsWith('{"kind":')) events.push(JSON.parse(line));
  }
  const event = kind => events.find(e => e.kind === kind);
  assert.equal(event('error'), undefined);
  assert.equal(events.at(-1)?.kind, 'done', `${scheme} did not finish`);
  const env = event('env');
  assert.ok(env?.origin.startsWith(`${scheme}://`));
  if (scheme === 'bigos') continue; // Diagnostic only: this origin may lose isolation in a WebKit update.
  assert.equal(env.crossOriginIsolated, true);
  assert.equal(env.sharedArrayBuffer, 'function');
  assert.equal(env.sharedMemory2GiB, 2 ** 31);
  assert.equal(event('threads')?.memoryIsShared, true);
  assert.equal(event('instances')?.reached, 12000);
  assert.ok(event('calls')?.nsPerCall > 0);
  assert.ok(event('hotLoop')?.gigaOpsPerSec.some(n => n > 0));
  for (const pressure of ['idle', 'smallObjects', 'bigBuffers']) {
    const gc = events.find(e => e.kind === 'gc2' && e.what === 'instance' && e.pressure === pressure);
    assert.equal(gc?.collected, 3000, `Finalization incomplete under ${pressure}`);
  }
}
console.log('WebKit probe passed.');
