import { defineConfig, devices } from '@playwright/test';

import { SERVER_LOG, testDatabaseUrl } from './e2e/environment';

const PORT = Number(process.env.PLAYWRIGHT_PORT ?? 3117);
const origin = `http://localhost:${PORT}`;

/**
 * Browser tests of whole journeys, against a production build and a throwaway
 * database on this machine. Email goes to the server log, films come from the
 * database, and Clerk is off, so nothing outside the machine is contacted.
 */
export default defineConfig({
  testDir: './e2e',
  globalSetup: './e2e/global-setup.ts',
  workers: process.env.CI ? 2 : 3,
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  // No retries: a journey that only sometimes works is a finding.
  retries: 0,
  reporter: process.env.CI ? 'line' : 'list',
  timeout: 90_000,
  expect: { timeout: 10_000 },
  use: {
    ...devices['Desktop Chrome'],
    baseURL: origin,
    actionTimeout: 10_000,
    trace: 'retain-on-failure',
    launchOptions: { executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH || undefined },
  },
  webServer: {
    command: `DATABASE_URL= DIRECT_DATABASE_URL= npm run db:migrate:test && npm run build && npx next start --port ${PORT} > ${SERVER_LOG} 2>&1`,
    url: `${origin}/login`,
    // Never test some other app that happens to hold this port.
    reuseExistingServer: process.env.PLAYWRIGHT_REUSE_SERVER === '1',
    timeout: 240_000,
    env: {
      DATABASE_URL: testDatabaseUrl(),
      DIRECT_DATABASE_URL: testDatabaseUrl(),
      TEST_DATABASE_URL: testDatabaseUrl(),
      TEST_DIRECT_DATABASE_URL: testDatabaseUrl(),
      SESSION_SECRET: 'browser-tests-only-secret-000000000000000000',
      NEXT_PUBLIC_SITE_URL: origin,
      MOVIE_PROVIDER: 'offline',
      SIGNUP_LIMIT: '100000',
      // Empty, not absent, so a developer's .env.local cannot fill them in.
      SIGNUPS_CLOSED: '',
      RESEND_API_KEY: '',
      TMDB_API_KEY: '',
      CLERK_SIGN_IN: '',
      NEXT_TELEMETRY_DISABLED: '1',
    },
  },
});
