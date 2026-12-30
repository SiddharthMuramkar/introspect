import { defineConfig, devices } from '@playwright/test';

if (
  process.env.NODE_ENV !== 'production' &&
  process.env.VERCEL_ENV !== 'production' &&
  process.env.VERCEL_ENV !== 'preview' &&
  (process.env.INTROSPECT_TEST_ADAPTERS === undefined ||
    process.env.INTROSPECT_TEST_ADAPTERS.trim() === '')
) {
  process.env.INTROSPECT_TEST_ADAPTERS = '1';
}

const E2E_PORT = Number(process.env.PLAYWRIGHT_PORT || 3199);
const E2E_BASE_URL = process.env.PLAYWRIGHT_BASE_URL || `http://127.0.0.1:${E2E_PORT}`;
const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://introspect:introspect@127.0.0.1:5439/introspect_test';

export default defineConfig({
  testDir: './tests/e2e',
  outputDir: process.env.PLAYWRIGHT_OUTPUT_DIR || '/tmp/introspect-playwright-results',
  // Serial execution (fullyParallel: false, workers: 1) is required because E2E specs share
  // a single TEST_DATABASE_URL (mutating global active_release and clearing guest_ip_creations)
  // plus global in-process test adapters (LithosAI / Pinecone mocks) inside the single dev server.
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: process.env.PLAYWRIGHT_JSON_OUTPUT
    ? [['list'], ['json', { outputFile: process.env.PLAYWRIGHT_JSON_OUTPUT }]]
    : 'list',
  timeout: 45_000,
  use: {
    baseURL: E2E_BASE_URL,
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'desktop-chrome',
      grepInvert: /@mobile-only/,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1280, height: 800 },
      },
    },
    {
      name: 'mobile-390',
      testIgnore: [
        '**/debrief-card-159.spec.ts',
        '**/source-marks-155.spec.ts',
        '**/fix-rounds-165.spec.ts',
      ],
      grepInvert: /@desktop-only/,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
      },
    },
  ],
  webServer: {
    command: `pnpm exec tsx scripts/migrate.ts && pnpm exec next dev --hostname 127.0.0.1 --port ${E2E_PORT}`,
    url: `${E2E_BASE_URL}/`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      ...process.env,
      INTROSPECT_TEST_ADAPTERS: '1',
      APP_ORIGIN: E2E_BASE_URL,
      DATABASE_URL: TEST_DB_URL,
      DATABASE_URL_UNPOOLED: TEST_DB_URL,
      TEST_DATABASE_URL: TEST_DB_URL,
      LITHOSAI_API_KEY: process.env.LITHOSAI_API_KEY || 'test-lithosai-key',
    },
  },
});
