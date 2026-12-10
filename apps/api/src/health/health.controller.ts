import { Controller, Get, Logger, ServiceUnavailableException } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { SkipThrottle } from '@nestjs/throttler';
import { Queue } from 'bullmq';
import { PrismaService } from '../prisma/prisma.service';
import { QUEUES } from '../queue/queues';

@SkipThrottle()
@Controller('health')
export class HealthController {
  private readonly logger = new Logger(HealthController.name);

  constructor(
    private readonly prisma: PrismaService,
    @InjectQueue(QUEUES.orderExpiry) private readonly queue: Queue,
  ) {}

  @Get()
  async check() {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      await this.queue.getJobCounts(); // round-trip to Redis
      return { status: 'ok' };
    } catch (err) {
      // Details (hosts, ports, driver errors) go to the log, not to the client.
      this.logger.error(`Health check failed: ${(err as Error).message}`);
      throw new ServiceUnavailableException('Dependency unavailable');
    }
  }
}
