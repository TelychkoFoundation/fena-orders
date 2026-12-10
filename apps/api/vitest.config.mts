import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

/** Integration tests use their own database and Redis DB, never the demo data. */
const testEnv = {
  DATABASE_URL: 'postgresql://fena:fena@localhost:5433/fena_orders_test',
  REDIS_URL: 'redis://localhost:6380/1',
  EMAIL_FAILURE_RATE: '0',
  REFUND_PROCESSING_MS: '0',
  ORDER_EXPIRY_SECONDS: '600',
  REFUND_WINDOW_DAYS: '14',
};
Object.assign(process.env, testEnv); // visible to globalSetup as well as the test workers

export default defineConfig({
  // SWC emits decorator metadata, which NestJS DI needs.
  plugins: [swc.vite({ module: { type: 'es6' } })],
  test: {
    include: ['src/**/*.spec.ts', 'test/**/*.spec.ts'],
    env: testEnv,
    globalSetup: ['test/global-setup.ts'],
    // Test files share one database.
    fileParallelism: false,
    testTimeout: 20_000,
    hookTimeout: 30_000,
  },
});
