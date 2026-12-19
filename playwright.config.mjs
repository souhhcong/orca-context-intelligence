import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './test',
  testMatch: '**/*.pw.spec.mjs',
  fullyParallel: true,
  reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:4173',
    browserName: 'chromium',
    headless: true
  },
  webServer: {
    command: 'node test/panel-server.mjs',
    url: 'http://127.0.0.1:4173/panel/index.html',
    reuseExistingServer: !process.env.CI
  }
});
