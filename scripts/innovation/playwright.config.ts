import { defineConfig, devices } from '@playwright/test'

export default defineConfig({
  testDir: '.',
  testMatch: 'presentation.spec.ts',
  outputDir: '../../.cache/innovation-test-results',
  workers: 1,
  reporter: 'list',
  use: {
    ...devices['Desktop Chrome'],
    channel: process.env.PLAYWRIGHT_CHANNEL || 'chrome',
    baseURL: 'http://127.0.0.1:4178',
    trace: 'off',
  },
  webServer: {
    command: 'npm run dev:innovation',
    cwd: '../..',
    url: 'http://127.0.0.1:4178/private/innovation',
    reuseExistingServer: true,
  },
})
