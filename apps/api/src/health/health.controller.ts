import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { PrismaService } from '../prisma/prisma.service';
import { QUEUES } from '../queue/queues';

@Controller('health')
export class HealthController {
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
      throw new ServiceUnavailableException({ status: 'error', message: (err as Error).message });
    }
  }
}
