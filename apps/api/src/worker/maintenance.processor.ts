import { Logger, OnApplicationBootstrap } from '@nestjs/common';
import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import type { Job, Queue } from 'bullmq';
import { OrderLifecycle } from '../orders/order-lifecycle.service';
import { PrismaService } from '../prisma/prisma.service';
import { JOBS, QUEUES } from '../queue/queues';

const SWEEP_EVERY_MS = 30_000;
const SWEEP_BATCH = 100;
const PURGE_EVERY_MS = 60 * 60 * 1000;
const IDEMPOTENCY_TTL_HOURS = 24;

/**
 * Periodic jobs. BullMQ job schedulers are stored in Redis and upserted by id,
 * so with N worker instances each job still runs once per interval.
 */
@Processor(QUEUES.maintenance)
export class MaintenanceProcessor extends WorkerHost implements OnApplicationBootstrap {
  private readonly logger = new Logger(MaintenanceProcessor.name);

  constructor(
    @InjectQueue(QUEUES.maintenance) private readonly queue: Queue,
    private readonly lifecycle: OrderLifecycle,
    private readonly prisma: PrismaService,
  ) {
    super();
  }

  async onApplicationBootstrap(): Promise<void> {
    await this.queue.upsertJobScheduler(JOBS.sweepExpiredOrders, { every: SWEEP_EVERY_MS }, { name: JOBS.sweepExpiredOrders });
    await this.queue.upsertJobScheduler(JOBS.purgeIdempotencyKeys, { every: PURGE_EVERY_MS }, { name: JOBS.purgeIdempotencyKeys });
  }

  async process(job: Job): Promise<void> {
    switch (job.name) {
      case JOBS.sweepExpiredOrders:
        return this.sweepExpiredOrders();
      case JOBS.purgeIdempotencyKeys:
        return this.purgeIdempotencyKeys();
      default:
        this.logger.warn(`Unknown maintenance job ${job.name}`);
    }
  }

  /**
   * Safety net for the delayed jobs: catches orders whose job was lost
   * (Redis data loss, enqueue failure at creation, worker down past the deadline).
   */
  private async sweepExpiredOrders(): Promise<void> {
    const overdue = await this.lifecycle.findOverdue(SWEEP_BATCH);
    let expired = 0;
    for (const id of overdue) {
      if (await this.lifecycle.expire(id)) expired++;
    }
    if (expired) this.logger.log(`Sweeper expired ${expired} order(s) missed by delayed jobs`);
  }

  private async purgeIdempotencyKeys(): Promise<void> {
    const { count } = await this.prisma.idempotencyKey.deleteMany({
      where: { createdAt: { lt: new Date(Date.now() - IDEMPOTENCY_TTL_HOURS * 3600_000) } },
    });
    if (count) this.logger.log(`Purged ${count} idempotency key(s)`);
  }
}
