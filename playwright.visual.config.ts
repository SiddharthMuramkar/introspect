import { defineConfig, devices } from '@playwright/test';
import {
  LOOK_LOCK_VIEWPORTS,
  assertLinuxX64ForScreenshots,
} from './src/lib/look-lock/manifest';

// Refuse direct screenshot runs on macOS or non-linux-x64 environments.
assertLinuxX64ForScreenshots();

const VISUAL_PORT = Number(process.env.PLAYWRIGHT_PORT || 3241);
const VISUAL_BASE_URL = process.env.PLAYWRIGHT_BASE_URL || `http://127.0.0.1:${VISUAL_PORT}`;
const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://introspect:introspect@127.0.0.1:5439/introspect_test';

export default defineConfig({
  testDir: './tests/visual',
  outputDir: process.env.PLAYWRIGHT_OUTPUT_DIR || '/tmp/introspect-playwright-visual',
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  workers: 1,
  reporter: 'list',
  timeout: 360_000,
  use: {
    baseURL: VISUAL_BASE_URL,
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    trace: 'off',
    locale: 'en-US',
    timezoneId: 'UTC',
    deviceScaleFactor: 1,
    reducedMotion: 'reduce',
    colorScheme: 'dark',
    launchOptions: {
      args: [
        '--disable-gpu',
        '--disable-gpu-compositing',
        '--disable-gpu-rasterization',
        '--disable-partial-raster',
        '--disable-skia-runtime-opts',
        '--num-raster-threads=1',
        '--force-color-profile=srgb',
      ],
    },
  },
  projects: LOOK_LOCK_VIEWPORTS.map((vp) => ({
    name: vp.id,
    use: {
      ...devices['Desktop Chrome'],
      viewport: { width: vp.width, height: vp.height },
      deviceScaleFactor: 1,
      locale: 'en-US',
      timezoneId: 'UTC',
      reducedMotion: 'reduce',
      colorScheme: 'dark',
    },
  })),
  webServer: {
    command: `pnpm exec tsx scripts/migrate.ts && pnpm exec next dev --hostname 127.0.0.1 --port ${VISUAL_PORT}`,
    url: `${VISUAL_BASE_URL}/`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      ...process.env,
      TZ: 'UTC',
      INTROSPECT_TEST_ADAPTERS: '1',
      AUTH_SIGN_UP_ENABLED: 'true',
      APP_ORIGIN: VISUAL_BASE_URL,
      DATABASE_URL: TEST_DB_URL,
      DATABASE_URL_UNPOOLED: TEST_DB_URL,
      TEST_DATABASE_URL: TEST_DB_URL,
      LITHOSAI_API_KEY: process.env.LITHOSAI_API_KEY || 'test-lithosai-key',
    },
  },
});
