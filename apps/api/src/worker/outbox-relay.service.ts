import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import type { JobsOptions, Queue } from 'bullmq';
import { PrismaService } from '../prisma/prisma.service';
import { JOBS, QUEUES } from '../queue/queues';

const POLL_INTERVAL_MS = 1_000;
const BATCH_SIZE = 50;

/** Outbox event type (as stored in the DB) -> where and how it is processed. */
const ROUTES = {
  'order.paid': {
    queue: QUEUES.email,
    job: JOBS.sendOrderConfirmation,
    opts: { attempts: 5, backoff: { type: 'exponential', delay: 2_000 } }, // ~2+4+8+16s
  },
  'refund.requested': {
    queue: QUEUES.refunds,
    job: JOBS.processRefund,
    opts: { attempts: 5, backoff: { type: 'exponential', delay: 5_000 } },
  },
} as const satisfies Record<string, { queue: string; job: string; opts: JobsOptions }>;

type EventType = keyof typeof ROUTES;

/**
 * Transactional outbox relay: moves committed events from Postgres to BullMQ.
 *
 * `FOR UPDATE SKIP LOCKED` lets several worker instances poll concurrently without
 * publishing the same row twice. If the worker dies after enqueueing but before the
 * commit, the row is published again; `jobId = event id` dedupes live jobs and the
 * processors skip events that are already done. Delivery is at-least-once.
 */
@Injectable()
export class OutboxRelay implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(OutboxRelay.name);
  private timer?: NodeJS.Timeout;
  private running?: Promise<unknown>;
  private stopped = false;
  private readonly queues: Record<string, Queue>;

  constructor(
    private readonly prisma: PrismaService,
    @InjectQueue(QUEUES.email) email: Queue,
    @InjectQueue(QUEUES.refunds) refunds: Queue,
  ) {
    this.queues = { [QUEUES.email]: email, [QUEUES.refunds]: refunds };
  }

  onApplicationBootstrap(): void {
    this.schedule();
  }

  async onApplicationShutdown(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.running;
  }

  private schedule(): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.running = this.tick()
        .catch((err: Error) => this.logger.error(`Relay tick failed: ${err.message}`))
        .finally(() => this.schedule());
    }, POLL_INTERVAL_MS);
  }

  /** Publishes one batch. Returns the number of events published. */
  async tick(): Promise<number> {
    return this.prisma.$transaction(async (tx) => {
      const events = await tx.$queryRaw<{ id: string; type: EventType }[]>`
        SELECT id, type::text AS type FROM outbox_events
         WHERE status = 'pending'
         ORDER BY created_at
         LIMIT ${BATCH_SIZE}
           FOR UPDATE SKIP LOCKED`;
      if (events.length === 0) return 0;

      for (const event of events) {
        const route = ROUTES[event.type];
        await this.queues[route.queue].add(
          route.job,
          { eventId: event.id },
          { ...route.opts, jobId: event.id, removeOnComplete: true, removeOnFail: true },
        );
      }
      await tx.outboxEvent.updateMany({
        where: { id: { in: events.map((e) => e.id) } },
        data: { status: 'published', publishedAt: new Date() },
      });
      this.logger.log(`Published ${events.length} outbox event(s)`);
      return events.length;
    });
  }
}
