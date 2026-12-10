import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { Customer, DiscountCoupon, Prisma } from '../generated/prisma/client';
import { DomainError } from '../common/errors';
import { normaliseEmail } from '../common/email';
import { orderExpiryMs, vatRateBps } from '../config/business';
import { PrismaService } from '../prisma/prisma.service';
import { priceFor, type Currency } from '../products/price';
import { ExpiryScheduler } from './expiry.scheduler';
import { orderDetailsInclude, toOrderDto, type OrderDto } from './order.mapper';
import { priceLines, type Category, type PricedLine, type Totals } from './pricing';
import { MAX_QUANTITY, OrderIdParam, type OrderRequest } from './orders.schemas';

/** Product fields needed to price a line; same shape whether read normally or returned by the stock UPDATE. */
interface ProductRow {
  id: string;
  name: string;
  category: Category | null;
  inStock: number;
  allowSellingWhenOutOfStock: boolean;
  priceGbpMinor: number | null;
  priceEurMinor: number | null;
}

interface Item {
  productId: string;
  quantity: number;
}

interface PricedOrder {
  customer: Customer;
  currency: Currency;
  vatRateBps: number;
  coupon: DiscountCoupon | null;
  lines: Array<PricedLine & { productName: string; backorder: boolean }>;
  totals: Totals;
}

@Injectable()
export class OrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly expiry: ExpiryScheduler,
  ) {}

  /** Prices an order exactly as `create` would, without reserving anything. */
  async quote(req: OrderRequest) {
    const priced = await this.prepare(req);
    return {
      currency: priced.currency,
      deliveryCountry: priced.customer.deliveryCountry,
      vatRateBps: priced.vatRateBps,
      coupon: priced.coupon
        ? { code: priced.coupon.code, discountBps: priced.coupon.discountBps, category: priced.coupon.category }
        : null,
      lines: priced.lines.map(({ productId, productName, category, unitPriceMinor, quantity, subtotalMinor, discountMinor, netMinor, vatMinor, totalMinor, backorder }) => ({
        productId, productName, category, unitPriceMinor, quantity, subtotalMinor, discountMinor, netMinor, vatMinor, totalMinor, backorder,
      })),
      totals: priced.totals,
    };
  }

  /**
   * Creates the order and reserves stock and coupon in one transaction.
   * Validation runs first for clear errors; the transaction then re-checks everything
   * with conditional updates, so concurrent checkouts cannot oversell or double-use a coupon.
   */
  async create(req: OrderRequest): Promise<OrderDto> {
    const pre = await this.prepare(req);
    const orderId = randomUUID();
    const createdAt = new Date();
    const expiresAt = new Date(createdAt.getTime() + orderExpiryMs);

    await this.prisma.$transaction(async (tx) => {
      // 1. Stock. Fixed product-id order => consistent row-lock order => no deadlocks between checkouts.
      const locked: ProductRow[] = [];
      for (const line of [...pre.lines].sort((a, b) => a.productId.localeCompare(b.productId))) {
        const rows = await tx.$queryRaw<ProductRow[]>`
          UPDATE products
             SET in_stock = in_stock - ${line.quantity}
           WHERE id = ${line.productId}::uuid
             AND (in_stock >= ${line.quantity} OR allow_selling_when_out_of_stock)
          RETURNING id, name, category, in_stock + ${line.quantity} AS "inStock",
                    allow_selling_when_out_of_stock AS "allowSellingWhenOutOfStock",
                    price_gbp_minor AS "priceGbpMinor", price_eur_minor AS "priceEurMinor"`;
        if (rows.length === 0) {
          throw new DomainError('INSUFFICIENT_STOCK', 'Not enough stock for one or more products', {
            items: [{ productId: line.productId, requested: line.quantity }],
          });
        }
        locked.push(rows[0]);
      }

      // 2. Re-price from the locked rows: the snapshot is exactly what was reserved.
      const items = pre.lines.map(({ productId, quantity }) => ({ productId, quantity }));
      const final = buildPricing(items, locked, pre.currency, pre.coupon, pre.vatRateBps);

      // 3. Coupon. Conditional update: only one open order can hold it.
      if (pre.coupon) {
        const { count } = await tx.discountCoupon.updateMany({
          where: { id: pre.coupon.id, state: 'available', expired: false },
          data: { state: 'reserved', orderId },
        });
        if (count === 0) throw new DomainError('COUPON_UNAVAILABLE', 'Coupon is already used or held by another open order');
      }

      // 4. Order with snapshot of prices, VAT rate and discount.
      await tx.order.create({
        data: {
          id: orderId,
          customerId: pre.customer.id,
          customerEmail: pre.customer.email,
          deliveryCountry: pre.customer.deliveryCountry,
          currency: pre.currency,
          vatRateBps: pre.vatRateBps,
          couponId: pre.coupon?.id,
          couponCode: pre.coupon?.code,
          couponDiscountBps: pre.coupon?.discountBps,
          couponCategory: pre.coupon?.category,
          ...final.totals,
          createdAt,
          expiresAt,
          lines: {
            create: final.lines.map((l) => ({
              productId: l.productId,
              productName: l.productName,
              category: l.category,
              unitPriceMinor: l.unitPriceMinor,
              quantity: l.quantity,
              subtotalMinor: l.subtotalMinor,
              discountMinor: l.discountMinor,
              netMinor: l.netMinor,
              vatMinor: l.vatMinor,
              totalMinor: l.totalMinor,
              backorder: l.backorder,
            })),
          },
        },
      });
    });

    // After commit: a job for an uncommitted order would be pointless.
    await this.expiry.schedule(orderId, expiresAt);
    return this.get(orderId);
  }

  async get(id: string): Promise<OrderDto> {
    const order = await this.prisma.order.findUnique({ where: { id }, include: orderDetailsInclude });
    if (!order) throw new DomainError('ORDER_NOT_FOUND', 'Order not found');
    return toOrderDto(order);
  }

  /** Customer's orders, newest first, keyset-paginated on (createdAt, id). */
  async list(email: string, limit: number, cursor?: string) {
    const customer = await this.prisma.customer.findUnique({ where: { email: normaliseEmail(email) } });
    if (!customer) throw new DomainError('CUSTOMER_NOT_FOUND', 'No customer with this email', undefined, 404);

    const after = cursor ? decodeCursor(cursor) : null;
    const where: Prisma.OrderWhereInput = {
      customerId: customer.id,
      ...(after && {
        OR: [{ createdAt: { lt: after.createdAt } }, { createdAt: after.createdAt, id: { lt: after.id } }],
      }),
    };
    const rows = await this.prisma.order.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      include: { _count: { select: { lines: true } } },
    });
    const page = rows.slice(0, limit);
    const last = page.at(-1);

    return {
      items: page.map((o) => ({
        id: o.id,
        number: o.number,
        status: o.status,
        currency: o.currency,
        totalMinor: o.totalMinor,
        lineCount: o._count.lines,
        createdAt: o.createdAt,
        expiresAt: o.expiresAt,
        paidAt: o.paidAt,
      })),
      nextCursor: rows.length > limit && last ? encodeCursor(last.createdAt, last.id) : null,
    };
  }

  /** Read-only validation and pricing shared by quote and create. */
  private async prepare(req: OrderRequest): Promise<PricedOrder> {
    const customer = await this.prisma.customer.findUnique({ where: { email: normaliseEmail(req.email) } });
    if (!customer) throw new DomainError('CUSTOMER_NOT_FOUND', 'No customer with this email');

    const items = mergeItems(req.items);
    const products = await this.prisma.product.findMany({ where: { id: { in: items.map((i) => i.productId) } } });

    const missing = items.filter((i) => !products.some((p) => p.id === i.productId)).map((i) => i.productId);
    if (missing.length) throw new DomainError('PRODUCT_NOT_FOUND', 'Unknown products', { productIds: missing });

    const insufficient = items
      .map((i) => ({ item: i, product: products.find((p) => p.id === i.productId)! }))
      .filter(({ item, product }) => !product.allowSellingWhenOutOfStock && product.inStock < item.quantity)
      .map(({ item, product }) => ({ productId: item.productId, requested: item.quantity, available: Math.max(product.inStock, 0) }));
    if (insufficient.length) {
      throw new DomainError('INSUFFICIENT_STOCK', 'Not enough stock for one or more products', { items: insufficient });
    }

    const currency = customer.orderCurrency;
    const coupon = req.couponCode ? await this.findCoupon(customer.id, req.couponCode) : null;
    const rate = vatRateBps[customer.deliveryCountry];
    const priced = buildPricing(items, products, currency, coupon, rate);

    if (coupon?.category && !priced.lines.some((l) => l.category === coupon.category)) {
      throw new DomainError('COUPON_NOT_APPLICABLE', `Coupon applies only to ${coupon.category} products`, {
        category: coupon.category,
      });
    }

    return { customer, currency, vatRateBps: rate, coupon, ...priced };
  }

  private async findCoupon(customerId: string, code: string): Promise<DiscountCoupon> {
    const coupon = await this.prisma.discountCoupon.findUnique({ where: { customerId_code: { customerId, code } } });
    if (!coupon) throw new DomainError('COUPON_NOT_FOUND', 'Coupon not found for this customer');
    if (coupon.expired) throw new DomainError('COUPON_EXPIRED', 'Coupon has expired');
    if (coupon.state !== 'available') {
      throw new DomainError('COUPON_UNAVAILABLE', 'Coupon is already used or held by another open order');
    }
    return coupon;
  }
}

/** Duplicate product lines are merged; the merged quantity must still be within limits. */
export function mergeItems(items: Item[]): Item[] {
  const merged = new Map<string, number>();
  for (const { productId, quantity } of items) merged.set(productId, (merged.get(productId) ?? 0) + quantity);
  const result = [...merged].map(([productId, quantity]) => ({ productId, quantity }));
  const tooMany = result.filter((i) => i.quantity > MAX_QUANTITY);
  if (tooMany.length) {
    throw new DomainError('VALIDATION_ERROR', `Quantity per product must be at most ${MAX_QUANTITY}`, {
      productIds: tooMany.map((i) => i.productId),
    });
  }
  return result;
}

function buildPricing(
  items: Item[],
  products: ProductRow[],
  currency: Currency,
  coupon: Pick<DiscountCoupon, 'discountBps' | 'category'> | null,
  rate: number,
) {
  const byId = new Map(products.map((p) => [p.id, p]));
  const unavailable = items.filter((i) => priceFor(byId.get(i.productId)!, currency) === null).map((i) => i.productId);
  if (unavailable.length) {
    throw new DomainError('PRODUCT_UNAVAILABLE_IN_CURRENCY', `Some products are not sold in ${currency}`, {
      productIds: unavailable,
      currency,
    });
  }

  const { lines, totals } = priceLines(
    items.map((i) => {
      const p = byId.get(i.productId)!;
      return { productId: p.id, unitPriceMinor: priceFor(p, currency)!, quantity: i.quantity, category: p.category };
    }),
    coupon && { discountBps: coupon.discountBps, category: coupon.category },
    rate,
  );

  return {
    lines: lines.map((l) => {
      const p = byId.get(l.productId)!;
      return { ...l, productName: p.name, backorder: p.inStock < l.quantity };
    }),
    totals,
  };
}

function encodeCursor(createdAt: Date, id: string): string {
  return Buffer.from(`${createdAt.toISOString()}|${id}`).toString('base64url');
}

function decodeCursor(cursor: string): { createdAt: Date; id: string } {
  const [iso, id] = Buffer.from(cursor, 'base64url').toString().split('|');
  const createdAt = new Date(iso);
  if (!OrderIdParam.safeParse(id).success || Number.isNaN(createdAt.getTime())) {
    throw new DomainError('VALIDATION_ERROR', 'Invalid cursor');
  }
  return { createdAt, id };
}
