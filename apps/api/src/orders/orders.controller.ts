import { Body, Controller, Get, HttpCode, Param, Post, Query, UseInterceptors } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { MINUTE_MS } from '../common/rate-limit/rate-limit.module';
import { env } from '../config/env';
import { DomainError } from '../common/errors';
import { Idempotent, IdempotencyInterceptor } from '../common/idempotency/idempotency.interceptor';
import { parse } from '../common/zod';
import { OrderLifecycle } from './order-lifecycle.service';
import { OrdersService } from './orders.service';
import { ListOrdersQuery, OrderIdParam, OrderRequest, PaymentRequest } from './orders.schemas';

@Controller('orders')
@UseInterceptors(IdempotencyInterceptor)
export class OrdersController {
  constructor(
    private readonly orders: OrdersService,
    private readonly lifecycle: OrderLifecycle,
  ) {}

  @Post('quote')
  @HttpCode(200)
  quote(@Body() body: unknown) {
    return this.orders.quote(parse(OrderRequest, body));
  }

  /** Each order holds stock for 10 minutes, so creation gets a much lower limit than reads. */
  @Post()
  @Idempotent()
  @Throttle({ default: { limit: env.RATE_LIMIT_CHECKOUT_PER_MINUTE, ttl: MINUTE_MS } })
  create(@Body() body: unknown) {
    return this.orders.create(parse(OrderRequest, body));
  }

  @Get()
  list(@Query() query: unknown) {
    const { email, limit, cursor } = parse(ListOrdersQuery, query);
    return this.orders.list(email, limit, cursor);
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.orders.get(orderId(id));
  }

  /** Simulated payment. A declined payment is a valid outcome (201), not an HTTP error. */
  @Post(':id/payments')
  @Idempotent()
  async pay(@Param('id') id: string, @Body() body: unknown) {
    const { outcome, failureReason } = parse(PaymentRequest, body);
    const attempt = await this.lifecycle.pay(orderId(id), outcome, failureReason);
    return {
      attempt: {
        id: attempt.id,
        outcome: attempt.outcome,
        amountMinor: attempt.amountMinor,
        failureReason: attempt.failureReason,
        createdAt: attempt.createdAt,
      },
      order: await this.orders.get(id),
    };
  }

  @Post(':id/cancel')
  @HttpCode(200)
  async cancel(@Param('id') id: string) {
    await this.lifecycle.cancel(orderId(id));
    return this.orders.get(id);
  }

  /** Accepted for asynchronous processing: the order moves to refund_pending, the worker completes it. */
  @Post(':id/refund')
  @HttpCode(202)
  @Idempotent()
  async refund(@Param('id') id: string) {
    await this.lifecycle.requestRefund(orderId(id));
    return this.orders.get(id);
  }
}

/** Malformed ids are simply orders that don't exist. */
export function orderId(id: string): string {
  if (!OrderIdParam.safeParse(id).success) throw new DomainError('ORDER_NOT_FOUND', 'Order not found');
  return id;
}
