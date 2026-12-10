import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp, IDS, resetDb, stockOf, type TestContext } from './helpers';

let ctx: TestContext;
const http = () => request(ctx.app.getHttpServer());
const order = (body: Record<string, unknown>) => ({ email: 'alice@example.com', ...body });

beforeAll(async () => {
  ctx = await createApp();
});
afterAll(async () => {
  await ctx.app.close();
});
beforeEach(async () => {
  await resetDb(ctx.prisma);
  ctx.enqueued.length = 0;
});

describe('POST /orders', () => {
  it('creates an order with a full snapshot, reserves stock and coupon, schedules expiry', async () => {
    const res = await http()
      .post('/api/orders')
      .send(order({ items: [{ productId: IDS.desk, quantity: 2 }, { productId: IDS.hub, quantity: 1 }], couponCode: ' furniture20 ' }))
      .expect(201);

    expect(res.body).toMatchObject({
      status: 'awaiting_payment',
      currency: 'GBP',
      vatRateBps: 2000,
      coupon: { code: 'FURNITURE20', discountBps: 2000, category: 'furniture' },
      // desk: 20000 - 4000 = 16000 + VAT 3200; hub: 1999 + VAT 400 (399.8 rounded half-up)
      totals: { subtotalMinor: 21999, discountMinor: 4000, netMinor: 17999, vatMinor: 3600, totalMinor: 21599 },
      availableActions: ['pay', 'cancel'],
    });
    expect(new Date(res.body.expiresAt).getTime() - new Date(res.body.createdAt).getTime()).toBe(600_000);

    expect(await stockOf(ctx.prisma, IDS.desk)).toBe(1);
    const coupon = await ctx.prisma.discountCoupon.findFirstOrThrow({ where: { code: 'FURNITURE20' } });
    expect(coupon).toMatchObject({ state: 'reserved', orderId: res.body.id });
    expect(ctx.enqueued).toEqual([
      expect.objectContaining({ name: 'expire-order', data: { orderId: res.body.id }, opts: expect.objectContaining({ jobId: res.body.id }) }),
    ]);
  });

  it('keeps the price snapshot when the catalogue price changes later', async () => {
    const res = await http().post('/api/orders').send(order({ items: [{ productId: IDS.hub, quantity: 1 }] })).expect(201);
    await ctx.prisma.product.update({ where: { id: IDS.hub }, data: { priceGbpMinor: 9999 } });
    const after = await http().get(`/api/orders/${res.body.id}`).expect(200);
    expect(after.body.lines[0].unitPriceMinor).toBe(1999);
    expect(after.body.totals.totalMinor).toBe(res.body.totals.totalMinor);
  });

  it('never oversells under concurrent checkouts', async () => {
    // 3 desks in stock, 10 customers try to buy one each at the same time.
    const results = await Promise.all(
      Array.from({ length: 10 }, () => http().post('/api/orders').send(order({ items: [{ productId: IDS.desk, quantity: 1 }] }))),
    );
    const codes = results.map((r) => r.status).sort();
    expect(codes.filter((c) => c === 201)).toHaveLength(3);
    expect(codes.filter((c) => c === 409)).toHaveLength(7);
    expect(results.find((r) => r.status === 409)?.body.error.code).toBe('INSUFFICIENT_STOCK');
    expect(await stockOf(ctx.prisma, IDS.desk)).toBe(0);
  });

  it('lets only one open order hold a single-use coupon, and rolls back the loser’s stock', async () => {
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        http().post('/api/orders').send(order({ items: [{ productId: IDS.hub, quantity: 1 }], couponCode: 'WELCOME10' })),
      ),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409).every((r) => r.body.error.code === 'COUPON_UNAVAILABLE')).toBe(true);
    expect(await stockOf(ctx.prisma, IDS.hub)).toBe(99); // only the winner's unit is reserved
  });

  it('sells past zero only for backorder products and flags the line', async () => {
    const res = await http().post('/api/orders').send(order({ items: [{ productId: IDS.shelf, quantity: 2 }] })).expect(201);
    expect(res.body.lines[0].backorder).toBe(true);
    expect(await stockOf(ctx.prisma, IDS.shelf)).toBe(-2);
  });

  it('merges duplicate lines and validates the merged quantity', async () => {
    const res = await http()
      .post('/api/orders/quote')
      .send(order({ items: [{ productId: IDS.hub, quantity: 2 }, { productId: IDS.hub, quantity: 3 }] }))
      .expect(200);
    expect(res.body.lines).toHaveLength(1);
    expect(res.body.lines[0].quantity).toBe(5);

    const tooMany = await http()
      .post('/api/orders/quote')
      .send(order({ items: [{ productId: IDS.hub, quantity: 60 }, { productId: IDS.hub, quantity: 60 }] }))
      .expect(400);
    expect(tooMany.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('quote has no side effects', async () => {
    await http().post('/api/orders/quote').send(order({ items: [{ productId: IDS.desk, quantity: 3 }], couponCode: 'WELCOME10' })).expect(200);
    expect(await stockOf(ctx.prisma, IDS.desk)).toBe(3);
    expect(await ctx.prisma.order.count()).toBe(0);
    expect((await ctx.prisma.discountCoupon.findFirstOrThrow({ where: { code: 'WELCOME10' } })).state).toBe('available');
  });

  it.each([
    ['unknown customer', { email: 'nobody@example.com', items: [{ productId: IDS.hub, quantity: 1 }] }, 422, 'CUSTOMER_NOT_FOUND'],
    ['product not sold in EUR', { email: 'sean@example.ie', items: [{ productId: IDS.gbpOnly, quantity: 1 }] }, 422, 'PRODUCT_UNAVAILABLE_IN_CURRENCY'],
    ['insufficient stock', order({ items: [{ productId: IDS.desk, quantity: 4 }] }), 409, 'INSUFFICIENT_STOCK'],
    ['expired coupon', order({ items: [{ productId: IDS.hub, quantity: 1 }], couponCode: 'OLD15' }), 422, 'COUPON_EXPIRED'],
    ["another customer's coupon", order({ items: [{ productId: IDS.hub, quantity: 1 }], couponCode: 'TECH15' }), 422, 'COUPON_NOT_FOUND'],
    ['category coupon without matching items', order({ items: [{ productId: IDS.hub, quantity: 1 }], couponCode: 'FURNITURE20' }), 422, 'COUPON_NOT_APPLICABLE'],
    ['zero quantity', order({ items: [{ productId: IDS.hub, quantity: 0 }] }), 400, 'VALIDATION_ERROR'],
    ['fractional quantity', order({ items: [{ productId: IDS.hub, quantity: 1.5 }] }), 400, 'VALIDATION_ERROR'],
  ])('rejects %s', async (_name, body, status, code) => {
    const res = await http().post('/api/orders').send(body).expect(status);
    expect(res.body.error.code).toBe(code);
    expect(await ctx.prisma.order.count()).toBe(0);
  });

  it('applies IE VAT and EUR prices from the customer profile', async () => {
    const res = await http()
      .post('/api/orders')
      .send({ email: 'SEAN@example.ie ', items: [{ productId: IDS.hub, quantity: 3 }], couponCode: 'tech15' })
      .expect(201);
    // 3 × 2333 = 6999; discount 15% = 1049.85 -> 1050; net 5949; VAT 23% = 1368.27 -> 1368
    expect(res.body).toMatchObject({
      currency: 'EUR',
      vatRateBps: 2300,
      totals: { subtotalMinor: 6999, discountMinor: 1050, netMinor: 5949, vatMinor: 1368, totalMinor: 7317 },
    });
  });
});

describe('input hardening', () => {
  it('a malformed list cursor is a 400, not a database error', async () => {
    const cursor = Buffer.from(`${new Date().toISOString()}|not-a-uuid`).toString('base64url');
    const res = await http().get(`/api/orders?email=alice@example.com&cursor=${cursor}`).expect(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('only accepts known decline reasons, since they are shown to the customer', async () => {
    const { body } = await http().post('/api/orders').send(order({ items: [{ productId: IDS.hub, quantity: 1 }] })).expect(201);
    await http().post(`/api/orders/${body.id}/payments`).send({ outcome: 'failure', failureReason: 'Call +44 000 to fix your card' }).expect(400);
    await http().post(`/api/orders/${body.id}/payments`).send({ outcome: 'failure', failureReason: 'insufficient_funds' }).expect(201);
  });
});

describe('Idempotency-Key', () => {
  const body = order({ items: [{ productId: IDS.hub, quantity: 1 }] });

  it('replays the first response instead of creating a second order', async () => {
    const first = await http().post('/api/orders').set('Idempotency-Key', 'k1').send(body).expect(201);
    const retry = await http().post('/api/orders').set('Idempotency-Key', 'k1').send(body).expect(201);
    expect(retry.headers['idempotent-replayed']).toBe('true');
    expect(retry.body.id).toBe(first.body.id);
    expect(await ctx.prisma.order.count()).toBe(1);
    expect(await stockOf(ctx.prisma, IDS.hub)).toBe(99);
  });

  it('handles concurrent duplicates: one order, the other request is told to retry', async () => {
    const results = await Promise.all([1, 2, 3].map(() => http().post('/api/orders').set('Idempotency-Key', 'k2').send(body)));
    expect(await ctx.prisma.order.count()).toBe(1);
    for (const r of results) {
      expect([201, 409]).toContain(r.status);
      if (r.status === 409) expect(r.body.error.code).toBe('IDEMPOTENCY_IN_PROGRESS');
    }
  });

  it('rejects reusing a key for a different request', async () => {
    await http().post('/api/orders').set('Idempotency-Key', 'k3').send(body).expect(201);
    const res = await http()
      .post('/api/orders')
      .set('Idempotency-Key', 'k3')
      .send(order({ items: [{ productId: IDS.hub, quantity: 2 }] }))
      .expect(422);
    expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_MISMATCH');
  });

  it('takes over a key left in progress by a crashed request after a timeout', async () => {
    await ctx.prisma.$executeRaw`
      INSERT INTO idempotency_keys (scope, key, request_hash, status, created_at)
      VALUES ('POST /api/orders', 'k5', 'whatever', 'in_progress', now())`;
    await http().post('/api/orders').set('Idempotency-Key', 'k5').send(body).expect(422); // different body: mismatch

    const hash = (await ctx.prisma.idempotencyKey.findFirstOrThrow({ where: { key: 'k5' } })).requestHash;
    expect(hash).toBe('whatever');
    await ctx.prisma.idempotencyKey.deleteMany({ where: { key: 'k5' } });

    await http().post('/api/orders').set('Idempotency-Key', 'k6').send(body).expect(201);
    await ctx.prisma.$executeRaw`
      UPDATE idempotency_keys SET status = 'in_progress', created_at = now() - interval '2 minutes' WHERE key = 'k6'`;
    const retry = await http().post('/api/orders').set('Idempotency-Key', 'k6').send(body).expect(201);
    expect(retry.headers['idempotent-replayed']).toBeUndefined(); // handler ran again
  });

  it('releases the key when the request fails, so the client can retry', async () => {
    const tooMany = order({ items: [{ productId: IDS.desk, quantity: 3 }] });
    await http().post('/api/orders').send(order({ items: [{ productId: IDS.desk, quantity: 1 }] })).expect(201);
    await http().post('/api/orders').set('Idempotency-Key', 'k4').send(tooMany).expect(409);
    await ctx.prisma.product.update({ where: { id: IDS.desk }, data: { inStock: 5 } }); // restocked
    await http().post('/api/orders').set('Idempotency-Key', 'k4').send(tooMany).expect(201);
  });
});
