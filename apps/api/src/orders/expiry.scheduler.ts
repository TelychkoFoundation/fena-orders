import { Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { JOBS, QUEUES } from '../queue/queues';

const ENQUEUE_TIMEOUT_MS = 2_000;

/**
 * Schedules the delayed expiry job right after the order is committed.
 * Best effort by design: if Redis is unavailable the order is still created and
 * the periodic sweeper in the worker expires it. Never blocks checkout for long.
 */
@Injectable()
export class ExpiryScheduler {
  private readonly logger = new Logger(ExpiryScheduler.name);

  constructor(@InjectQueue(QUEUES.orderExpiry) private readonly queue: Queue) {}

  async schedule(orderId: string, expiresAt: Date): Promise<void> {
    const enqueue = this.queue.add(
      JOBS.expireOrder,
      { orderId },
      {
        jobId: orderId, // one job per order; re-adding is a no-op
        delay: Math.max(0, expiresAt.getTime() - Date.now()),
        attempts: 5,
        backoff: { type: 'exponential', delay: 1_000 },
        removeOnComplete: true,
        removeOnFail: 1_000,
      },
    );
    try {
      await withTimeout(enqueue, ENQUEUE_TIMEOUT_MS);
    } catch (err) {
      this.logger.warn(`Could not schedule expiry for order ${orderId}; sweeper will handle it: ${(err as Error).message}`);
    }
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
