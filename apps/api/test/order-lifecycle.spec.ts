import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { OrderLifecycle } from '../src/orders/order-lifecycle.service';
import { MaintenanceProcessor } from '../src/worker/maintenance.processor';
import type { Job } from 'bullmq';
import { createApp, IDS, makeOverdue, resetDb, stockOf, type TestContext } from './helpers';

let ctx: TestContext;
let lifecycle: OrderLifecycle;
const http = () => request(ctx.app.getHttpServer());

beforeAll(async () => {
  ctx = await createApp();
  lifecycle = ctx.app.get(OrderLifecycle);
});
afterAll(async () => {
  await ctx.app.close();
});
beforeEach(async () => {
  await resetDb(ctx.prisma);
});

/** Places an order for 2 desks with coupon WELCOME10 (stock 3 -> 1, coupon reserved). */
async function placeOrder(): Promise<string> {
  const res = await http()
    .post('/api/orders')
    .send({ email: 'alice@example.com', items: [{ productId: IDS.desk, quantity: 2 }], couponCode: 'WELCOME10' })
    .expect(201);
  return res.body.id;
}
const pay = (id: string, outcome: 'success' | 'failure' = 'success') =>
  http().post(`/api/orders/${id}/payments`).send({ outcome });
const customer = () => ctx.prisma.customer.findUniqueOrThrow({ where: { id: IDS.alice } });
const coupon = () => ctx.prisma.discountCoupon.findFirstOrThrow({ where: { code: 'WELCOME10' } });

describe('payment', () => {
  it('a failed attempt is recorded and the order stays payable', async () => {
    const id = await placeOrder();
    const res = await pay(id, 'failure').expect(201);
    expect(res.body.attempt).toMatchObject({ outcome: 'failed', failureReason: expect.any(String) });
    expect(res.body.order).toMatchObject({ status: 'awaiting_payment', availableActions: ['pay', 'cancel'] });
    expect((await customer()).abandonedOrdersCount).toBe(0); // a failed attempt is not abandonment
  });

  it('success marks the order paid, consumes the coupon and writes the email event atomically', async () => {
    const id = await placeOrder();
    const res = await pay(id).expect(201);
    expect(res.body.order).toMatchObject({ status: 'paid', availableActions: ['refund'], confirmationEmail: { status: 'pending' } });
    expect(await coupon()).toMatchObject({ state: 'used', orderId: id });
    expect((await customer()).completedOrdersCount).toBe(1);
    expect(await ctx.prisma.outboxEvent.findMany({ where: { orderId: id } })).toEqual([
      expect.objectContaining({ type: 'order_paid', status: 'pending' }),
    ]);
  });

  it('concurrent double payment charges once', async () => {
    const id = await placeOrder();
    const results = await Promise.all([pay(id), pay(id), pay(id)]);
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(2);
    expect(await ctx.prisma.paymentAttempt.count({ where: { outcome: 'succeeded' } })).toBe(1);
    expect(await ctx.prisma.outboxEvent.count()).toBe(1);
    expect((await customer()).completedOrdersCount).toBe(1);
  });

  it('payment vs cancel at the same moment: exactly one wins and side effects match the winner', async () => {
    for (let i = 0; i < 5; i++) {
      await resetDb(ctx.prisma);
      const id = await placeOrder();
      const [p, c] = await Promise.all([pay(id), http().post(`/api/orders/${id}/cancel`)]);
      const payWon = p.status === 201;
      expect(payWon ? c.status : p.status).toBe(409); // the loser is told the action is no longer possible
      if (!payWon) expect(c.status).toBe(200);

      const order = await ctx.prisma.order.findUniqueOrThrow({ where: { id } });
      expect(order.status).toBe(payWon ? 'paid' : 'cancelled');
      if (payWon) {
        expect(await stockOf(ctx.prisma, IDS.desk)).toBe(1);
        expect((await coupon()).state).toBe('used');
      } else {
        expect(await stockOf(ctx.prisma, IDS.desk)).toBe(3);
        expect((await coupon()).state).toBe('available');
        expect(await ctx.prisma.outboxEvent.count()).toBe(0);
      }
    }
  });

  it('rejects payment after the deadline even if the expiry job has not run yet, and expires the order', async () => {
    const id = await placeOrder();
    await makeOverdue(ctx.prisma, id);
    const res = await pay(id).expect(409);
    expect(res.body.error).toMatchObject({ code: 'INVALID_STATE', details: { status: 'expired' } });

    const order = await ctx.prisma.order.findUniqueOrThrow({ where: { id } });
    expect(order.status).toBe('expired');
    expect(await stockOf(ctx.prisma, IDS.desk)).toBe(3);
    expect((await coupon()).state).toBe('available');
  });
});

describe('expiry', () => {
  it('releases stock and coupon and counts an abandoned checkout', async () => {
    const id = await placeOrder();
    await makeOverdue(ctx.prisma, id);
    expect(await lifecycle.expire(id)).toBe(true);

    expect(await stockOf(ctx.prisma, IDS.desk)).toBe(3);
    expect(await coupon()).toMatchObject({ state: 'available', orderId: null });
    expect((await customer()).abandonedOrdersCount).toBe(1);
  });

  it('is idempotent: a duplicate job or a sweeper pass does not release twice', async () => {
    const id = await placeOrder();
    await makeOverdue(ctx.prisma, id);
    const results = await Promise.all([lifecycle.expire(id), lifecycle.expire(id), lifecycle.expire(id)]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await stockOf(ctx.prisma, IDS.desk)).toBe(3);
    expect((await customer()).abandonedOrdersCount).toBe(1);
  });

  it('does nothing before the deadline or for a paid order', async () => {
    const open = await placeOrder();
    expect(await lifecycle.expire(open)).toBe(false);

    await ctx.prisma.product.update({ where: { id: IDS.desk }, data: { inStock: 10 } });
    const paid = (await http().post('/api/orders').send({ email: 'alice@example.com', items: [{ productId: IDS.desk, quantity: 1 }] })).body.id;
    await pay(paid).expect(201);
    await makeOverdue(ctx.prisma, paid);
    expect(await lifecycle.expire(paid)).toBe(false);
    expect((await ctx.prisma.order.findUniqueOrThrow({ where: { id: paid } })).status).toBe('paid');
  });

  it('the sweeper expires overdue orders whose delayed job was lost', async () => {
    const a = await placeOrder();
    await ctx.prisma.product.update({ where: { id: IDS.desk }, data: { inStock: 10 } });
    const b = (await http().post('/api/orders').send({ email: 'alice@example.com', items: [{ productId: IDS.desk, quantity: 1 }] })).body.id;
    await makeOverdue(ctx.prisma, a); // b is still within its 10 minutes

    const sweeper = new MaintenanceProcessor({} as never, lifecycle, ctx.prisma);
    await sweeper.process({ name: 'sweep-expired-orders' } as Job);

    const statuses = await ctx.prisma.order.findMany({ select: { id: true, status: true } });
    expect(statuses.find((o) => o.id === a)?.status).toBe('expired');
    expect(statuses.find((o) => o.id === b)?.status).toBe('awaiting_payment');
  });
});

describe('cancel', () => {
  it('releases the reservation; a cancelled order cannot be paid', async () => {
    const id = await placeOrder();
    const res = await http().post(`/api/orders/${id}/cancel`).expect(200);
    expect(res.body).toMatchObject({ status: 'cancelled', availableActions: [] });
    expect(await stockOf(ctx.prisma, IDS.desk)).toBe(3);
    expect((await customer()).abandonedOrdersCount).toBe(1);
    expect((await pay(id).expect(409)).body.error.details.status).toBe('cancelled');
  });
});

describe('refund request', () => {
  it('moves a paid order to refund_pending and writes the refund event', async () => {
    const id = await placeOrder();
    await pay(id).expect(201);
    const res = await http().post(`/api/orders/${id}/refund`).expect(202);
    expect(res.body).toMatchObject({ status: 'refund_pending', availableActions: [] });
    expect(await ctx.prisma.outboxEvent.count({ where: { orderId: id, type: 'refund_requested' } })).toBe(1);
  });

  it('is rejected after the 14-day window and for unpaid orders', async () => {
    const id = await placeOrder();
    await http().post(`/api/orders/${id}/refund`).expect(409);
    await pay(id).expect(201);
    await ctx.prisma.$executeRaw`UPDATE orders SET paid_at = now() - interval '15 days' WHERE id = ${id}::uuid`;

    const details = await http().get(`/api/orders/${id}`).expect(200);
    expect(details.body.availableActions).toEqual([]);
    expect((await http().post(`/api/orders/${id}/refund`).expect(409)).body.error.code).toBe('REFUND_WINDOW_CLOSED');
  });
});
