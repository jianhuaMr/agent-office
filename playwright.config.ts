import { defineConfig } from '@playwright/test';

/**
 * Electron E2E tests (tests/e2e). Run with `npm run test:e2e` — it builds the app first
 * and wraps Playwright in `xvfb-run` when there is no display (see scripts/run-e2e.mjs).
 */
export default defineConfig({
  testDir: 'tests/e2e',
  outputDir: 'test-results',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  workers: 1,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list']],
  use: {
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure'
  }
});
