import { defineConfig, devices } from '@playwright/test';

const url = 'http://localhost:3100';

export default defineConfig({
  testDir: 'test/e2e',
  outputDir: 'test-results',
  forbidOnly: Boolean(process.env.CI),
  // No retries: this project is about races, so a flaky test is a finding.
  retries: 0,
  // Long enough for a busy laptop or a small CI runner. A passing run never waits this long.
  timeout: 120_000,
  expect: { timeout: 20_000 },
  use: { baseURL: url, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'node scripts/demo.mjs start',
    url,
    gracefulShutdown: { signal: 'SIGTERM', timeout: 5_000 },
  },
});
