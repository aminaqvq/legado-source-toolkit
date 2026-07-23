import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  timeout: 30000,
  retries: 1,
  use: {
    baseURL: process.env.LST_E2E_WEB_URL ?? 'http://127.0.0.1:5173',
    headless: true,
  },
  webServer: process.env.LST_E2E
    ? undefined
    : {
        command: 'pnpm web:dev',
        port: 5173,
        timeout: 30000,
        reuseExistingServer: true,
      },
});
