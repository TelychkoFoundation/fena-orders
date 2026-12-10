import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests: real browser, real API, real worker, real Postgres/Redis/Mailpit.
 * Isolated from the dev setup: own database, Redis DB and ports, so `npm run dev` can keep running.
 */
const API_PORT = 3200;
const WEB_PORT = 5273;

const serverEnv = {
  ...process.env,
  DATABASE_URL: 'postgresql://fena:fena@localhost:5433/fena_orders_e2e',
  REDIS_URL: 'redis://localhost:6380/2',
  API_PORT: String(API_PORT),
  ORDER_EXPIRY_SECONDS: '20', // so the expiry test can watch it happen
  REFUND_PROCESSING_MS: '500',
  EMAIL_FAILURE_RATE: '0',
  RATE_LIMIT_CHECKOUT_PER_MINUTE: '1000', // reruns within a minute must not trip the limit
};

export default defineConfig({
  testDir: 'e2e',
  timeout: 90_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1, // one shared database
  retries: process.env.CI ? 1 : 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: `http://localhost:${WEB_PORT}`,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile', use: { ...devices['Pixel 7'] } },
  ],
  webServer: [
    {
      command:
        'node e2e/prepare-db.mjs && cd apps/api && npx nest build -p tsconfig.e2e.json && ' +
        'npx concurrently -k -n api,worker "node dist-e2e/main.js" "node dist-e2e/worker.js"',
      url: `http://localhost:${API_PORT}/api/health`,
      env: serverEnv,
      timeout: 180_000,
      reuseExistingServer: false,
      stdout: 'ignore',
      stderr: 'pipe',
    },
    {
      command: `npm run dev -w apps/web -- --port ${WEB_PORT} --strictPort`,
      url: `http://localhost:${WEB_PORT}`,
      env: { ...process.env, API_PROXY_TARGET: `http://localhost:${API_PORT}` },
      timeout: 60_000,
      reuseExistingServer: false,
    },
  ],
});
