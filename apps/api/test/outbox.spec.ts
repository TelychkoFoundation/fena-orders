import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { OrderLifecycle } from '../src/orders/order-lifecycle.service';
import { EmailProcessor } from '../src/worker/email.processor';
import type { MailerService } from '../src/worker/mailer.service';
import { OutboxRelay } from '../src/worker/outbox-relay.service';
import { OutboxService } from '../src/worker/outbox.service';
import { RefundProcessor } from '../src/worker/refund.processor';
import { createApp, fakeJob, IDS, resetDb, stockOf, type TestContext } from './helpers';

let ctx: TestContext;
const http = () => request(ctx.app.getHttpServer());

/** Captures what the relay publishes instead of talking to Redis. */
function queueStub() {
  const jobs: Array<{ name: string; data: { eventId: string }; opts: { jobId: string; attempts: number } }> = [];
  return { jobs, add: vi.fn(async (name, data, opts) => void jobs.push({ name, data, opts })) };
}

let emailQueue: ReturnType<typeof queueStub>;
let refundQueue: ReturnType<typeof queueStub>;
let relay: OutboxRelay;
let outbox: OutboxService;
const mailer = { send: vi.fn() };
let emails: EmailProcessor;

beforeAll(async () => {
  ctx = await createApp();
});
afterAll(async () => {
  await ctx.app.close();
});
beforeEach(async () => {
  await resetDb(ctx.prisma);
  emailQueue = queueStub();
  refundQueue = queueStub();
  relay = new OutboxRelay(ctx.prisma, emailQueue as never, refundQueue as never);
  outbox = new OutboxService(ctx.prisma);
  mailer.send.mockReset();
  emails = new EmailProcessor(ctx.prisma, mailer as unknown as MailerService, outbox);
});

async function paidOrder(): Promise<{ orderId: string; eventId: string }> {
  const { body } = await http()
    .post('/api/orders')
    .send({ email: 'alice@example.com', items: [{ productId: IDS.desk, quantity: 1 }] })
    .expect(201);
  await http().post(`/api/orders/${body.id}/payments`).send({ outcome: 'success' }).expect(201);
  const event = await ctx.prisma.outboxEvent.findFirstOrThrow({ where: { orderId: body.id } });
  return { orderId: body.id, eventId: event.id };
}
const emailStatus = async (orderId: string) => (await http().get(`/api/orders/${orderId}`)).body.confirmationEmail;
const orderStatus = async (orderId: string) => (await ctx.prisma.order.findUniqueOrThrow({ where: { id: orderId } })).status;

describe('outbox relay', () => {
  it('publishes each committed event once, keyed by event id for dedupe', async () => {
    const { eventId } = await paidOrder();
    expect(await relay.tick()).toBe(1);
    expect(await relay.tick()).toBe(0);
    expect(emailQueue.jobs).toEqual([
      expect.objectContaining({ name: 'send-order-confirmation', data: { eventId }, opts: expect.objectContaining({ jobId: eventId, attempts: 5 }) }),
    ]);
    expect((await ctx.prisma.outboxEvent.findUniqueOrThrow({ where: { id: eventId } })).status).toBe('published');
  });

  it('two relays running concurrently do not publish the same event twice', async () => {
    await paidOrder();
    const other = new OutboxRelay(ctx.prisma, emailQueue as never, refundQueue as never);
    const [a, b] = await Promise.all([relay.tick(), other.tick()]);
    expect(a + b).toBe(1);
    expect(emailQueue.jobs).toHaveLength(1);
  });

  it('leaves the event pending if the queue is down, and publishes it on a later tick', async () => {
    const { eventId } = await paidOrder();
    emailQueue.add.mockRejectedValueOnce(new Error('Redis unavailable'));
    await expect(relay.tick()).rejects.toThrow('Redis unavailable');
    expect((await ctx.prisma.outboxEvent.findUniqueOrThrow({ where: { id: eventId } })).status).toBe('pending');
    expect(await relay.tick()).toBe(1);
  });
});

describe('order confirmation email', () => {
  it('sends the email with the order breakdown and marks it sent', async () => {
    const { orderId, eventId } = await paidOrder();
    mailer.send.mockResolvedValue(undefined);
    await emails.process(fakeJob({ eventId }));

    expect(mailer.send).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'alice@example.com', messageId: eventId, subject: 'Order #1 confirmed', text: expect.stringContaining('Total paid: £120.00') }),
    );
    expect(await emailStatus(orderId)).toEqual({ status: 'sent', attempts: 1 });
  });

  it('a failure never touches the paid order; after the last retry the email is kept as failed for resend', async () => {
    const { orderId, eventId } = await paidOrder();
    mailer.send.mockRejectedValue(new Error('SMTP 451 try later'));

    for (let attempt = 0; attempt < 5; attempt++) {
      await expect(emails.process(fakeJob({ eventId }, attempt, 5))).rejects.toThrow('SMTP 451');
      expect(await orderStatus(orderId)).toBe('paid');
    }
    const event = await ctx.prisma.outboxEvent.findUniqueOrThrow({ where: { id: eventId } });
    expect(event).toMatchObject({ status: 'failed', attempts: 5, lastError: 'SMTP 451 try later' });
    expect(await emailStatus(orderId)).toEqual({ status: 'failed', attempts: 5 });

    // Manual resend (what `npm run outbox:retry` does) once the provider is back.
    await ctx.prisma.outboxEvent.update({ where: { id: eventId }, data: { status: 'pending', attempts: 0 } });
    mailer.send.mockResolvedValue(undefined);
    expect(await relay.tick()).toBe(1);
    await emails.process(fakeJob({ eventId }));
    expect(await emailStatus(orderId)).toEqual({ status: 'sent', attempts: 1 });
  });

  it('recovers from a transient failure on retry', async () => {
    const { orderId, eventId } = await paidOrder();
    mailer.send.mockRejectedValueOnce(new Error('timeout')).mockResolvedValueOnce(undefined);
    await expect(emails.process(fakeJob({ eventId }, 0))).rejects.toThrow();
    expect((await emailStatus(orderId)).status).toBe('pending');
    await emails.process(fakeJob({ eventId }, 1));
    expect(await emailStatus(orderId)).toEqual({ status: 'sent', attempts: 2 });
  });

  it('a duplicate delivery of an already sent event does not send again', async () => {
    const { eventId } = await paidOrder();
    mailer.send.mockResolvedValue(undefined);
    await emails.process(fakeJob({ eventId }));
    await emails.process(fakeJob({ eventId }));
    expect(mailer.send).toHaveBeenCalledTimes(1);
  });
});

describe('refund processing', () => {
  it('completes the refund asynchronously: restock, counter, idempotent on redelivery', async () => {
    const { orderId } = await paidOrder();
    await http().post(`/api/orders/${orderId}/refund`).expect(202);
    expect(await stockOf(ctx.prisma, IDS.desk)).toBe(2); // still sold until the refund completes

    await relay.tick();
    expect(refundQueue.jobs).toHaveLength(1);
    const processor = new RefundProcessor(ctx.prisma, ctx.app.get(OrderLifecycle), outbox);
    const job = fakeJob(refundQueue.jobs[0].data);
    await processor.process(job);
    await processor.process(job); // redelivered

    expect(await orderStatus(orderId)).toBe('refunded');
    expect(await stockOf(ctx.prisma, IDS.desk)).toBe(3);
    const alice = await ctx.prisma.customer.findUniqueOrThrow({ where: { id: IDS.alice } });
    expect(alice).toMatchObject({ completedOrdersCount: 0, abandonedOrdersCount: 0 });
  });
});
