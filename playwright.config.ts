import { defineConfig } from '@playwright/test';

const port = process.env.E2E_PORT ?? '18321';

export default defineConfig({
  testDir: 'e2e',
  workers: 2, // this PC is slow: never more
  fullyParallel: false,
  timeout: 15 * 60_000,
  expect: { timeout: 15_000 },
  reporter: [['list']],
  outputDir: 'test-results',
  use: { baseURL: `http://127.0.0.1:${port}`, trace: 'off', actionTimeout: 15_000 },
  projects: [
    { name: 'phone', use: { browserName: 'chromium', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } },
    { name: 'desktop', use: { browserName: 'chromium', viewport: { width: 1280, height: 800 } } },
  ],
  webServer: {
    command: 'node e2e/serve.ts',
    url: `http://127.0.0.1:${port}/api/family`,
    timeout: 180_000,
    reuseExistingServer: false,
  },
});
