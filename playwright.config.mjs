import { defineConfig } from '@playwright/test';

const origin = 'http://127.0.0.1:4371';

export default defineConfig({
  testDir: './tests/e2e',
  outputDir: './.work/playwright-results',
  workers: 2,
  expect: { timeout: 10_000 },
  use: {
    baseURL: origin,
    launchOptions: { args: ['--disable-features=OverlayScrollbar'] },
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'npm run preview -- --host 127.0.0.1 --port 4371 --ignore-lock',
    url: origin,
    reuseExistingServer: false,
  },
});
