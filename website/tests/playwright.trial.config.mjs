import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: 'editor-trial.spec.mjs',
  outputDir: '../../test-results/website-trial',
  timeout: 30_000,
  workers: 1,
  use: { trace: 'retain-on-failure' },
});
