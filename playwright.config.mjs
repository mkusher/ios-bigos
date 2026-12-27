import { defineConfig, devices } from '@playwright/test';

const port = process.env.BIGOS_TEST_PORT ?? '8088';
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: 'tests',
  timeout: 15 * 60_000,
  workers: 1,             // Avoid overlapping VM memory and timing measurements.
  reporter: 'list',
  use: { baseURL },
  projects: [
    { name: 'bootstrap', testMatch: /bootstrap\.spec/, timeout: 20_000, use: devices['Desktop Safari'] },
    { name: 'webkit', testMatch: /(boot|licenses)\.spec/, use: devices['Desktop Safari'] },
    { name: 'devices', testMatch: /devices\.spec/, use: devices['Desktop Safari'] },
    { name: 'bench', testMatch: /bench\.spec/, use: devices['Desktop Safari'] },
  ],
  webServer: { command: 'node tests/server.mjs', env: { PORT: port }, url: baseURL, reuseExistingServer: false },
});
