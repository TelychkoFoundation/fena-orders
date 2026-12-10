// Fresh, seeded database and empty Redis DB for the E2E run. Runs before the servers start.
import { execSync } from 'node:child_process';
import pg from 'pg';
import { Redis } from 'ioredis';

const url = new URL(process.env.DATABASE_URL);
const dbName = url.pathname.slice(1);
if (!dbName.endsWith('_e2e')) throw new Error(`Refusing to reset ${dbName}`);

const admin = new pg.Client({ connectionString: Object.assign(new URL(url), { pathname: '/postgres' }).toString() });
await admin.connect();
const { rowCount } = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [dbName]);
if (!rowCount) await admin.query(`CREATE DATABASE "${dbName}"`);
await admin.end();

const opts = { cwd: 'apps/api', stdio: 'inherit', env: process.env };
execSync('npx prisma migrate deploy', opts);

const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
await db.query(`TRUNCATE idempotency_keys, outbox_events, payment_attempts, order_lines, orders,
                discount_coupons, products, customers RESTART IDENTITY CASCADE`);
await db.end();
execSync('npx prisma db seed', opts);

const redis = new Redis(process.env.REDIS_URL);
await redis.flushdb();
await redis.quit();
