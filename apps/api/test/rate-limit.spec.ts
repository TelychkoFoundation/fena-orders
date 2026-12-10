import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { TestContext } from './helpers';

// Low limits for this file only. Env is parsed when the app modules load, so set it before importing them.
process.env.RATE_LIMIT_CHECKOUT_PER_MINUTE = '3';
process.env.RATE_LIMIT_LOOKUP_PER_MINUTE = '2';
const { createApp, IDS, resetDb } = await import('./helpers');
const { RedisThrottlerStorage } = await import('../src/common/rate-limit/redis-throttler.storage');

let ctx: TestContext;
const http = () => request(ctx.app.getHttpServer());

beforeAll(async () => {
  ctx = await createApp();
});
afterAll(async () => {
  await ctx.app.close();
});
beforeEach(async () => {
  await resetDb(ctx.prisma);
  await ctx.app.get(RedisThrottlerStorage).clear();
});

describe('rate limiting', () => {
  it('limits order creation per client and says when to retry', async () => {
    const create = () =>
      http().post('/api/orders').send({ email: 'alice@example.com', items: [{ productId: IDS.hub, quantity: 1 }] });
    for (let i = 0; i < 3; i++) await create().expect(201);

    const blocked = await create().expect(429);
    expect(blocked.body.error.code).toBe('TOO_MANY_REQUESTS');
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    expect(await ctx.prisma.order.count()).toBe(3); // the blocked request did nothing
  });

  it('limits customer lookups, which would otherwise allow email enumeration', async () => {
    for (let i = 0; i < 2; i++) await http().get('/api/customers/lookup?email=nobody@example.com').expect(404);
    await http().get('/api/customers/lookup?email=alice@example.com').expect(429);
  });

  it('keeps reads and other routes on the generous default limit', async () => {
    for (let i = 0; i < 3; i++) {
      await http().post('/api/orders').send({ email: 'alice@example.com', items: [{ productId: IDS.hub, quantity: 1 }] });
    }
    await http().get('/api/products?currency=GBP').expect(200);
    await http().get('/api/health').expect(200);
  });

  it('counts across API instances, because counters live in Redis', async () => {
    const other = await createApp(); // a second instance sharing the same Redis
    try {
      const body = { email: 'alice@example.com', items: [{ productId: IDS.hub, quantity: 1 }] };
      await http().post('/api/orders').send(body).expect(201);
      await request(other.app.getHttpServer()).post('/api/orders').send(body).expect(201);
      await http().post('/api/orders').send(body).expect(201);
      await request(other.app.getHttpServer()).post('/api/orders').send(body).expect(429);
    } finally {
      await other.app.close();
    }
  });
});
