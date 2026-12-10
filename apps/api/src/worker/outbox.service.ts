import { Injectable } from '@nestjs/common';
import type { Job } from 'bullmq';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Status bookkeeping for outbox events. The outbox row, not the BullMQ job,
 * is the source of truth: it survives Redis loss and is what an operator re-sends.
 */
@Injectable()
export class OutboxService {
  constructor(private readonly prisma: PrismaService) {}

  /** Claims an attempt. Returns false if the event was already processed (duplicate delivery). */
  async begin(eventId: string): Promise<boolean> {
    const { count } = await this.prisma.outboxEvent.updateMany({
      where: { id: eventId, status: { in: ['pending', 'published'] } },
      data: { attempts: { increment: 1 } },
    });
    return count === 1;
  }

  async done(eventId: string): Promise<void> {
    await this.prisma.outboxEvent.update({
      where: { id: eventId },
      data: { status: 'done', processedAt: new Date(), lastError: null },
    });
  }

  /** Records the error; on the last attempt marks the event failed (kept for manual resend). */
  async recordFailure(eventId: string, job: Job, err: unknown): Promise<void> {
    const isLastAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
    await this.prisma.outboxEvent.update({
      where: { id: eventId },
      data: {
        lastError: err instanceof Error ? err.message : String(err),
        ...(isLastAttempt && { status: 'failed', processedAt: new Date() }),
      },
    });
  }
}
