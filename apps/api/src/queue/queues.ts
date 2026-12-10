import { BullModule } from '@nestjs/bullmq';
import { env } from '../config/env';

export const QUEUES = {
  orderExpiry: 'order-expiry',
  email: 'email',
  refunds: 'refunds',
  maintenance: 'maintenance',
} as const;

export const JOBS = {
  expireOrder: 'expire-order',
  sendOrderConfirmation: 'send-order-confirmation',
  processRefund: 'process-refund',
  sweepExpiredOrders: 'sweep-expired-orders',
  purgeIdempotencyKeys: 'purge-idempotency-keys',
} as const;

const redisUrl = new URL(env.REDIS_URL);

export const bullRoot = BullModule.forRoot({
  connection: {
    host: redisUrl.hostname,
    port: Number(redisUrl.port || 6379),
    password: redisUrl.password || undefined,
    db: Number(redisUrl.pathname.slice(1) || 0),
  },
});
