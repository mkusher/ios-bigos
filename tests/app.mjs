// Builds the app, installs it on a connected device, boots the VM there and checks the guest's results.
//   npm run test:app -- [DEVICE_ID | simulator] [--jit-off] [--quick] [--memory=512]
// simulator: the booted one. Needs the internet.
// Without DEVICE_ID, uses the only connected device with Developer Mode on. Results are also written to results/.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const args = process.argv.slice(2);
const options = args.filter((a) => a.startsWith('--'));
const xcrun = (...a) => execFileSync('xcrun', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
const temp = mkdtempSync(join(tmpdir(), 'bigos-app-'));
process.on('exit', () => rmSync(temp, { recursive: true, force: true }));

let device = args.find((a) => !a.startsWith('--'));
const simulator = device === 'simulator';
if (!device) {
  xcrun('devicectl', 'list', 'devices', '--json-output', join(temp, 'devices.json'));
  const found = JSON.parse(readFileSync(join(temp, 'devices.json'))).result.devices
    .filter((d) => d.connectionProperties?.pairingState === 'paired' && d.connectionProperties?.tunnelState === 'connected'
      && d.deviceProperties?.developerModeStatus === 'enabled');
  assert.equal(found.length, 1, `Pass a device ID: ${found.length} connected devices have Developer Mode on`);
  device = found[0].identifier;
}

const derived = 'engine/.cache/dd';
execFileSync('xcodebuild', ['-quiet', '-project', 'app/Bigos.xcodeproj', '-scheme', 'Bigos', '-configuration', 'Debug',
  '-destination', `generic/platform=iOS${simulator ? ' Simulator' : ''}`, '-derivedDataPath', derived, 'build'], { stdio: 'inherit' });
const app = `${derived}/Build/Products/Debug-iphone${simulator ? 'simulator' : 'os'}/Bigos.app`;
const bundle = execFileSync('plutil', ['-extract', 'CFBundleIdentifier', 'raw', `${app}/Info.plist`], { encoding: 'utf8' }).trim();
if (simulator) xcrun('simctl', 'install', 'booted', app);
else xcrun('devicectl', 'device', 'install', 'app', '--device', device, app);

const events = [], other = [];
const child = spawn('xcrun', [...(simulator ? ['simctl', 'launch', '--console', '--terminate-running-process', 'booted']
  : ['devicectl', 'device', 'process', 'launch', '--device', device, '--console', '--terminate-existing']),
  bundle, '--smoke', ...options], { stdio: ['ignore', 'pipe', 'inherit'] });
let buffer = '';
for await (const chunk of child.stdout) {
  buffer += chunk;
  const lines = buffer.split(/\r?\n/);
  buffer = lines.pop();
  for (const line of lines) {
    if (!line.startsWith('SMOKE ')) { other.push(line); continue; }
    console.log(line);
    events.push(JSON.parse(line.slice(6)));
  }
}

const [code, signal] = child.exitCode === null && child.signalCode === null
  ? await once(child, 'exit') : [child.exitCode, child.signalCode];
const event = (kind) => events.find((e) => e.kind === kind);
assert.equal(event('failed'), undefined);
assert.ok(event('done'), `The app ended early (devicectl exit ${code ?? signal}):\n${other.slice(-20).join('\n')}`);
assert.equal(event('uname').output, 'Linux 6.1.0 x86_64');
const input = Array.from({ length: 60000 }, (_, i) => `${i + 1}\n`).join('');
const checks = event('selfcheck').output.split('\n').map((l) => l.trim());
for (const a of ['sha256', 'sha512', 'md5']) assert.ok(checks.includes(`CHECK ${a} ${createHash(a).update(input).digest('hex')}`), a);
assert.equal(checks.at(-1), 'CHECK done');
const net = event('network');
assert.deepEqual(net.problems, []);
assert.match(net.address, /inet addr:10\.0\.2\.15 /);
assert.match(net.ping, / 0% packet loss/);
assert.match(net.dns, /example\.com/);
for (const a of ['http', 'https']) assert.match(net[a], /^\s*[1-9]\s*$/m, a);
assert.match(net.download, /^\s*10000000\s*$/m);
assert.equal(net.forward, 'hello\n');
const { stats } = event('stats');
assert.equal(stats.compileFailures, 0);
assert.equal(stats.modulesCompiled > 0, !options.includes('--jit-off'));

mkdirSync('results', { recursive: true });
const file = `results/${simulator ? 'simulator' : 'device'}-${options.includes('--jit-off') ? 'tci' : 'jit'}-${new Date().toISOString().slice(0, 16).replace(':', '')}.json`;
writeFileSync(file, JSON.stringify(events, null, 2) + '\n');
console.log(`Device test passed: ${file}`);
