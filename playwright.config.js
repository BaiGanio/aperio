// Playwright tier (spec S3.2, #338): a real Chrome against an in-process server.
// Run with `npm run test:browser`; it is not part of `npm test`.
// channel 'chrome' drives the installed Chrome (GitHub ubuntu runners ship it), so
// nothing downloads a browser. Output goes under var/ (git-ignored).

import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'tests/browser',
  testMatch: '**/*.spec.js',
  outputDir: 'var/playwright',
  timeout: 30_000,
  expect: { timeout: 5_000 },
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  reporter: [['line']],
  use: { channel: 'chrome', headless: true, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  // perf runs last and alone: a worst-frame bar measures the machine when other
  // workers share the CPU (tests/browser/chat.perf.spec.js).
  projects: [
    { name: 'ui', testIgnore: '**/*.perf.spec.js' },
    { name: 'perf', testMatch: '**/*.perf.spec.js', dependencies: ['ui'] },
  ],
});
