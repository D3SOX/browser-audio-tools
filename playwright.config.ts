import { defineConfig, devices } from '@playwright/test';

// Not "localhost", as the server would only listen on IPv6, while Firefox
// sometimes tries IPv4.
const baseURL = 'http://127.0.0.1:4517';

// Runs the production build with the real FFmpeg core. `bun test` uses a native
// FFmpeg instead.
export default defineConfig({
  testDir: 'e2e',
  // `bun test` would also run *.spec.ts files.
  testMatch: '*.e2e.ts',
  timeout: 60_000,
  expect: { timeout: 45_000 },
  forbidOnly: !!process.env.CI,
  use: { baseURL, trace: 'retain-on-failure' },
  projects: [
    { name: 'chromium', use: devices['Desktop Chrome'] },
    { name: 'firefox', use: devices['Desktop Firefox'] },
    { name: 'webkit', use: devices['Desktop Safari'] },
  ],
  webServer: {
    command:
      'bun run build && bun run preview --host 127.0.0.1 --port 4517 --ignore-lock',
    url: baseURL,
    stdout: 'pipe',
  },
});
