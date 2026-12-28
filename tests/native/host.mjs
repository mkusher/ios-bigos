import { execFileSync, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

/** Runs the Swift device servers. `event(name)` resolves with the next such event not returned before. */
export async function startDevices(origin, sanitize = '', network = undefined) {
  const path = execFileSync('tests/native/build.sh', { encoding: 'utf8', env: { ...process.env, SANITIZE: sanitize } }).trim();
  const child = spawn(path, [origin, ...(network ? [JSON.stringify(network)] : [])], { stdio: ['pipe', 'pipe', 'pipe'] });
  const events = [], waiting = new Set();
  let errors = '';
  child.stderr.on('data', (d) => { errors += d; });
  createInterface({ input: child.stdout }).on('line', (line) => {
    events.push(JSON.parse(line));
    for (const check of [...waiting]) check();
  });
  const event = (name, service, ms = 15_000) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      waiting.delete(check);
      reject(new Error(`no ${name} ${service ?? ''}; have ${JSON.stringify(events)}\n${errors}`));
    }, ms);
    const check = () => {
      const i = events.findIndex((e) => e.event === name && (!service || e.service === service));
      if (i < 0) return;
      clearTimeout(timer); waiting.delete(check);
      resolve(events.splice(i, 1)[0]);
    };
    waiting.add(check); check();
  });
  const exited = new Promise((r) => child.on('exit', (code, signal) => r({ code, signal, errors })));
  const { token, ports, problems } = await event('ready');
  return { token, ports, problems, errors: () => errors, event, events, command: (c) => child.stdin.write(`${c}\n`), finish: () => { child.stdin.end(); return exited; }, kill: () => child.kill() };
}
