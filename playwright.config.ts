import { defineConfig, devices } from '@playwright/test';
import { existsSync } from 'node:fs';

// Runs against the local dev servers (started here if not already running). Each test signs up
// its own fictional company, so no database reset is needed.
const local = '/opt/pw-browsers/chromium';
export default defineConfig({
  testDir: 'e2e',
  testIgnore: ['**/staging/**'], // hosted checks: npm run e2e:staging
  timeout: 60_000,
  workers: 1,
  use: {
    baseURL: 'http://localhost:5173',
    ...devices['Pixel 7'],
    launchOptions: existsSync(local) ? { executablePath: local } : {},
  },
  webServer: [
    { command: 'npm run dev:api', url: 'http://127.0.0.1:8787/api/health', reuseExistingServer: true, timeout: 60_000 },
    { command: 'npm run dev:web', url: 'http://localhost:5173', reuseExistingServer: true, timeout: 60_000 },
  ],
});
