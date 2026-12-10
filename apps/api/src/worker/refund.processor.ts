import { setTimeout as sleep } from 'node:timers/promises';
import { Logger } from '@nestjs/common';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import type { Job } from 'bullmq';
import { env } from '../config/env';
import { OrderLifecycle } from '../orders/order-lifecycle.service';
import { PrismaService } from '../prisma/prisma.service';
import { QUEUES } from '../queue/queues';
import { OutboxService } from './outbox.service';

/** Completes refunds asynchronously: refund_pending -> refunded after a simulated provider call. */
@Processor(QUEUES.refunds, { concurrency: 5 })
export class RefundProcessor extends WorkerHost {
  private readonly logger = new Logger(RefundProcessor.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly lifecycle: OrderLifecycle,
    private readonly outbox: OutboxService,
  ) {
    super();
  }

  async process(job: Job<{ eventId: string }>): Promise<void> {
    const { eventId } = job.data;
    if (!(await this.outbox.begin(eventId))) return;

    try {
      const event = await this.prisma.outboxEvent.findUniqueOrThrow({ where: { id: eventId } });
      // Simulated payment provider. A real call would pass eventId as the provider's idempotency key.
      await sleep(env.REFUND_PROCESSING_MS);
      await this.lifecycle.completeRefund(event.orderId);
      await this.outbox.done(eventId);
    } catch (err) {
      await this.outbox.recordFailure(eventId, job, err);
      this.logger.warn(`Refund ${eventId} failed (attempt ${job.attemptsMade + 1}): ${(err as Error).message}`);
      throw err;
    }
  }
}
