import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { OrderLifecycle } from './orders/order-lifecycle.service';
import { PrismaModule } from './prisma/prisma.module';
import { bullRoot, QUEUES } from './queue/queues';
import { EmailProcessor } from './worker/email.processor';
import { ExpiryProcessor } from './worker/expiry.processor';
import { MailerService } from './worker/mailer.service';
import { MaintenanceProcessor } from './worker/maintenance.processor';
import { OutboxRelay } from './worker/outbox-relay.service';
import { OutboxService } from './worker/outbox.service';
import { RefundProcessor } from './worker/refund.processor';

/** Worker process: queue consumers, outbox relay and scheduled jobs. No HTTP server. */
@Module({
  imports: [
    PrismaModule,
    bullRoot,
    BullModule.registerQueue(
      { name: QUEUES.orderExpiry },
      { name: QUEUES.email },
      { name: QUEUES.refunds },
      { name: QUEUES.maintenance },
    ),
  ],
  providers: [
    OrderLifecycle,
    OutboxService,
    OutboxRelay,
    MailerService,
    ExpiryProcessor,
    MaintenanceProcessor,
    EmailProcessor,
    RefundProcessor,
  ],
})
export class WorkerModule {}
