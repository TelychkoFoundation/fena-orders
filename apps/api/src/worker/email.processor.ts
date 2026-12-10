import { Logger } from '@nestjs/common';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import type { Job } from 'bullmq';
import { PrismaService } from '../prisma/prisma.service';
import { QUEUES } from '../queue/queues';
import { renderOrderConfirmation } from './email-template';
import { MailerService } from './mailer.service';
import { OutboxService } from './outbox.service';

/**
 * Sends the order confirmation. Runs outside the payment flow: a failure here
 * only affects the outbox event, never the order or payment status.
 */
@Processor(QUEUES.email, { concurrency: 5 })
export class EmailProcessor extends WorkerHost {
  private readonly logger = new Logger(EmailProcessor.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mailer: MailerService,
    private readonly outbox: OutboxService,
  ) {
    super();
  }

  async process(job: Job<{ eventId: string }>): Promise<void> {
    const { eventId } = job.data;
    if (!(await this.outbox.begin(eventId))) return; // already sent or given up

    try {
      const event = await this.prisma.outboxEvent.findUniqueOrThrow({ where: { id: eventId } });
      const order = await this.prisma.order.findUniqueOrThrow({
        where: { id: event.orderId },
        include: { lines: { orderBy: { productName: 'asc' } }, customer: true },
      });
      await this.mailer.send({ to: order.customerEmail, messageId: eventId, ...renderOrderConfirmation(order) });
      await this.outbox.done(eventId);
      this.logger.log(`Confirmation for order #${order.number} sent (attempt ${job.attemptsMade + 1})`);
    } catch (err) {
      await this.outbox.recordFailure(eventId, job, err);
      this.logger.warn(`Confirmation email ${eventId} failed (attempt ${job.attemptsMade + 1}): ${(err as Error).message}`);
      throw err; // BullMQ retries with exponential backoff
    }
  }
}
