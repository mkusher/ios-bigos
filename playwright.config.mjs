import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: 'tests',
  timeout: 15 * 60_000,
  workers: 1,             // timings and the self-check comparison need a quiet, shared process
  reporter: 'list',
  use: { baseURL: 'http://127.0.0.1:8087' },
  projects: [
    { name: 'webkit', testMatch: /boot\.spec/, use: devices['Desktop Safari'] },
    { name: 'bench', testMatch: /bench\.spec/, use: devices['Desktop Safari'] },
  ],
  webServer: { command: 'node tests/server.mjs', url: 'http://127.0.0.1:8087/', reuseExistingServer: true },
});
