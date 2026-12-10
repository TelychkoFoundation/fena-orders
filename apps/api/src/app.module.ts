import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { BullModule } from '@nestjs/bullmq';
import { HttpExceptionFilter } from './common/http-exception.filter';
import { RateLimitModule } from './common/rate-limit/rate-limit.module';
import { CustomersController } from './customers/customers.controller';
import { HealthController } from './health/health.controller';
import { OrdersModule } from './orders/orders.module';
import { PrismaModule } from './prisma/prisma.module';
import { ProductsController } from './products/products.controller';
import { bullRoot, QUEUES } from './queue/queues';

/** HTTP API process. Background jobs are registered in WorkerModule. */
@Module({
  imports: [PrismaModule, bullRoot, BullModule.registerQueue({ name: QUEUES.orderExpiry }), RateLimitModule, OrdersModule],
  controllers: [HealthController, CustomersController, ProductsController],
  providers: [{ provide: APP_FILTER, useClass: HttpExceptionFilter }],
})
export class AppModule {}
