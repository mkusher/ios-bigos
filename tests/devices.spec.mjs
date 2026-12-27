// The real engine against the app's real device servers, both on the Mac: npm run test:devices
import { expect, test } from '@playwright/test';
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
