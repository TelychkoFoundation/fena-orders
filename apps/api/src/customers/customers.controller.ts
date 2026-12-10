import { Controller, Get, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { MINUTE_MS } from '../common/rate-limit/rate-limit.module';
import { env } from '../config/env';
import { z } from 'zod';
import { DomainError } from '../common/errors';
import { normaliseEmail } from '../common/email';
import { EmailSchema, parse } from '../common/zod';
import { PrismaService } from '../prisma/prisma.service';

const LookupQuery = z.object({ email: EmailSchema });

@Controller('customers')
export class CustomersController {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Checkout needs the customer's country and currency before pricing.
   * Coupon codes are not exposed: the customer types the code. No auth (out of scope).
   */
  @Get('lookup')
  @Throttle({ default: { limit: env.RATE_LIMIT_LOOKUP_PER_MINUTE, ttl: MINUTE_MS } }) // slows down email enumeration
  async lookup(@Query() query: unknown) {
    const { email } = parse(LookupQuery, query);
    const customer = await this.prisma.customer.findUnique({ where: { email: normaliseEmail(email) } });
    if (!customer) throw new DomainError('CUSTOMER_NOT_FOUND', 'No customer with this email', undefined, 404);
    return {
      name: customer.name,
      email: customer.email,
      deliveryCountry: customer.deliveryCountry,
      orderCurrency: customer.orderCurrency,
    };
  }
}
