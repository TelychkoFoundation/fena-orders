import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getQueueToken } from '@nestjs/bullmq';
import type { Job } from 'bullmq';
import { AppModule } from '../src/app.module';
import { RedisThrottlerStorage } from '../src/common/rate-limit/redis-throttler.storage';
import { PrismaService } from '../src/prisma/prisma.service';
import { QUEUES } from '../src/queue/queues';

export const IDS = {
  alice: '00000000-0000-4000-8000-00000000000a', // GB / GBP
  sean: '00000000-0000-4000-8000-00000000000b', // IE / EUR
  desk: '00000000-0000-4000-8000-000000000001', // furniture, 3 in stock
  hub: '00000000-0000-4000-8000-000000000002', // electronics, plenty
  shelf: '00000000-0000-4000-8000-000000000003', // furniture, 0 in stock, backorder allowed
  gbpOnly: '00000000-0000-4000-8000-000000000004',
};

export interface TestContext {
  app: INestApplication;
  prisma: PrismaService;
  /** Jobs the API tried to enqueue (expiry), captured instead of hitting Redis. */
  enqueued: Array<{ name: string; data: unknown; opts: unknown }>;
}

/** Boots the real HTTP application against the test database, with the expiry queue stubbed. */
export async function createApp(): Promise<TestContext> {
  const enqueued: TestContext['enqueued'] = [];
  const queueStub = {
    add: async (name: string, data: unknown, opts: unknown) => enqueued.push({ name, data, opts }),
    getJobCounts: async () => ({}),
  };
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(getQueueToken(QUEUES.orderExpiry))
    .useValue(queueStub)
    .compile();
  const app = moduleRef.createNestApplication({ logger: false });
  app.setGlobalPrefix('api');
  await app.init();
  await app.get(RedisThrottlerStorage).clear(); // counters from a previous run must not leak in
  return { app, prisma: app.get(PrismaService), enqueued };
}

export async function resetDb(prisma: PrismaService): Promise<void> {
  await prisma.$executeRawUnsafe(`
    TRUNCATE idempotency_keys, outbox_events, payment_attempts, order_lines, orders,
             discount_coupons, products, customers RESTART IDENTITY CASCADE`);

  await prisma.customer.createMany({
    data: [
      { id: IDS.alice, name: 'Alice', email: 'alice@example.com', deliveryCountry: 'GB', orderCurrency: 'GBP' },
      { id: IDS.sean, name: 'Seán', email: 'sean@example.ie', deliveryCountry: 'IE', orderCurrency: 'EUR' },
    ],
  });
  await prisma.discountCoupon.createMany({
    data: [
      { customerId: IDS.alice, code: 'WELCOME10', discountBps: 1000, category: null },
      { customerId: IDS.alice, code: 'FURNITURE20', discountBps: 2000, category: 'furniture' },
      { customerId: IDS.alice, code: 'OLD15', discountBps: 1500, category: null, expired: true },
      { customerId: IDS.sean, code: 'TECH15', discountBps: 1500, category: 'electronics' },
    ],
  });
  await prisma.product.createMany({
    data: [
      { id: IDS.desk, name: 'Desk', shortDescription: '', inStock: 3, category: 'furniture', priceGbpMinor: 10000, priceEurMinor: 12000 },
      { id: IDS.hub, name: 'Hub', shortDescription: '', inStock: 100, category: 'electronics', priceGbpMinor: 1999, priceEurMinor: 2333 },
      { id: IDS.shelf, name: 'Shelf', shortDescription: '', inStock: 0, allowSellingWhenOutOfStock: true, category: 'furniture', priceGbpMinor: 5000, priceEurMinor: 6000 },
      { id: IDS.gbpOnly, name: 'GBP only', shortDescription: '', inStock: 10, category: null, priceGbpMinor: 999 },
    ],
  });
}

/** Simulates the passage of time: the order's payment deadline is now in the past. */
export async function makeOverdue(prisma: PrismaService, orderId: string): Promise<void> {
  await prisma.$executeRaw`UPDATE orders SET expires_at = now() - interval '1 second' WHERE id = ${orderId}::uuid`;
}

export async function stockOf(prisma: PrismaService, productId: string): Promise<number> {
  return (await prisma.product.findUniqueOrThrow({ where: { id: productId } })).inStock;
}

/** Minimal BullMQ job for calling processors directly. */
export function fakeJob<T>(data: T, attemptsMade = 0, attempts = 5): Job<T> {
  return { data, attemptsMade, opts: { attempts }, name: 'test' } as unknown as Job<T>;
}
