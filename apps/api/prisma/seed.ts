/**
 * Seeds customers and products. The JSON keeps the structure from the brief
 * (nested discountCoupons, priceList, discountPercentage) and is mapped to the
 * normalised schema here. Idempotent: existing rows are left untouched.
 */
import 'dotenv/config';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client';

type Category = 'furniture' | 'electronics' | null;

interface SeedData {
  customers: Array<{
    id: string;
    name: string;
    email: string;
    deliveryCountry: 'GB' | 'IE';
    orderCurrency: 'GBP' | 'EUR';
    completedOrdersCount: number;
    abandonedOrdersCount: number;
    discountCoupons: Array<{ code: string; expired: boolean; discountPercentage: number; category: Category }>;
  }>;
  products: Array<{
    id: string;
    name: string;
    shortDescription: string;
    inStock: number;
    allowSellingWhenOutOfStock: boolean;
    category: Category;
    priceList: { gbpMinor?: number; eurMinor?: number };
  }>;
}

/** 12.5% -> 1250 bps. Rejects values with more precision than basis points. */
function percentToBps(pct: number): number {
  const bps = Math.round(pct * 100);
  if (Math.abs(bps - pct * 100) > 1e-9 || bps <= 0 || bps > 10000) {
    throw new Error(`Unsupported discount percentage: ${pct}`);
  }
  return bps;
}

async function main() {
  const data = JSON.parse(readFileSync(join(__dirname, 'seed-data.json'), 'utf8')) as SeedData;
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }) });

  try {
    for (const c of data.customers) {
      const customer = await prisma.customer.upsert({
        where: { email: c.email.trim().toLowerCase() },
        update: {},
        create: {
          id: c.id,
          name: c.name,
          email: c.email.trim().toLowerCase(),
          deliveryCountry: c.deliveryCountry,
          orderCurrency: c.orderCurrency,
          completedOrdersCount: c.completedOrdersCount,
          abandonedOrdersCount: c.abandonedOrdersCount,
        },
      });
      for (const coupon of c.discountCoupons) {
        const code = coupon.code.trim().toUpperCase();
        await prisma.discountCoupon.upsert({
          where: { customerId_code: { customerId: customer.id, code } },
          update: {},
          create: {
            customerId: customer.id,
            code,
            expired: coupon.expired,
            discountBps: percentToBps(coupon.discountPercentage),
            category: coupon.category,
          },
        });
      }
    }

    for (const p of data.products) {
      await prisma.product.upsert({
        where: { id: p.id },
        update: {},
        create: {
          id: p.id,
          name: p.name,
          shortDescription: p.shortDescription,
          inStock: p.inStock,
          allowSellingWhenOutOfStock: p.allowSellingWhenOutOfStock,
          category: p.category,
          priceGbpMinor: p.priceList.gbpMinor ?? null,
          priceEurMinor: p.priceList.eurMinor ?? null,
        },
      });
    }

    console.log(`Seeded ${data.customers.length} customers and ${data.products.length} products.`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
