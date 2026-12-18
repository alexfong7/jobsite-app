import { defineConfig, devices } from '@playwright/test';
import { existsSync } from 'node:fs';

// Runs against a hosted copy: the local rehearsal (scripts/rehearsal.sh up) by default.
const local = '/opt/pw-browsers/chromium';
export default defineConfig({
  testDir: 'staging',
  timeout: 90_000,
  workers: 1,
  use: {
    baseURL: process.env.E2E_BASE_URL || 'http://localhost:10000',
    ...devices['Pixel 7'],
    launchOptions: existsSync(local) ? { executablePath: local } : {},
  },
});
