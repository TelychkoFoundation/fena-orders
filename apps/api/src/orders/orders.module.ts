import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { QUEUES } from '../queue/queues';
import { ExpiryScheduler } from './expiry.scheduler';
import { OrderLifecycle } from './order-lifecycle.service';
import { OrdersController } from './orders.controller';
import { OrdersService } from './orders.service';

@Module({
  imports: [BullModule.registerQueue({ name: QUEUES.orderExpiry })],
  controllers: [OrdersController],
  providers: [OrdersService, ExpiryScheduler, OrderLifecycle],
  exports: [OrdersService, OrderLifecycle],
})
export class OrdersModule {}
