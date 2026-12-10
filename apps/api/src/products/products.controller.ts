import { Controller, Get, Query } from '@nestjs/common';
import { z } from 'zod';
import { parse } from '../common/zod';
import { PrismaService } from '../prisma/prisma.service';
import { priceFor } from './price';

const ListQuery = z.object({ currency: z.enum(['GBP', 'EUR']) });

@Controller('products')
export class ProductsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  async list(@Query() query: unknown) {
    const { currency } = parse(ListQuery, query);
    const products = await this.prisma.product.findMany({ orderBy: { name: 'asc' } });
    return {
      items: products.map((p) => ({
        id: p.id,
        name: p.name,
        shortDescription: p.shortDescription,
        category: p.category,
        currency,
        /** Net price (excl. VAT); null = not sold in this currency. */
        unitPriceMinor: priceFor(p, currency),
        inStock: Math.max(p.inStock, 0),
        allowBackorder: p.allowSellingWhenOutOfStock,
      })),
    };
  }
}
