import { Logger } from '@nestjs/common';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import type { Job } from 'bullmq';
import { OrderLifecycle } from '../orders/order-lifecycle.service';
import { PrismaService } from '../prisma/prisma.service';
import { QUEUES } from '../queue/queues';

/**
 * Primary expiry path: one delayed job per order, scheduled by the API at creation.
 * The transition is conditional, so a job for an order that was paid or cancelled is a no-op.
 */
@Processor(QUEUES.orderExpiry, { concurrency: 10 })
export class ExpiryProcessor extends WorkerHost {
  private readonly logger = new Logger(ExpiryProcessor.name);

  constructor(
    private readonly lifecycle: OrderLifecycle,
    private readonly prisma: PrismaService,
  ) {
    super();
  }

  async process(job: Job<{ orderId: string }>): Promise<void> {
    const { orderId } = job.data;
    if (await this.lifecycle.expire(orderId)) return;

    // Not expired: either already closed (fine) or the job fired a moment before the DB clock
    // reached expires_at. In the latter case fail so BullMQ retries with backoff.
    const order = await this.prisma.order.findUnique({ where: { id: orderId }, select: { status: true } });
    if (order?.status === 'awaiting_payment') {
      throw new Error(`Order ${orderId} not yet due; retrying`);
    }
    this.logger.debug(`Order ${orderId} already ${order?.status ?? 'deleted'}; nothing to expire`);
  }
}
