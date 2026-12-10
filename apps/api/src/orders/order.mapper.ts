import type { Prisma } from '../generated/prisma/client';
import { refundWindowMs } from '../config/business';

export const orderDetailsInclude = {
  lines: { orderBy: { productName: 'asc' } },
  paymentAttempts: { orderBy: { createdAt: 'desc' } },
  outboxEvents: { where: { type: 'order_paid' }, orderBy: { createdAt: 'desc' }, take: 1 },
} satisfies Prisma.OrderInclude;

export type OrderWithDetails = Prisma.OrderGetPayload<{ include: typeof orderDetailsInclude }>;

export type OrderAction = 'pay' | 'cancel' | 'refund';

/** Actions offered for the current status. The server decides; the UI only renders them. */
export function availableActions(
  order: { status: string; expiresAt: Date; paidAt: Date | null },
  now = new Date(),
): OrderAction[] {
  if (order.status === 'awaiting_payment' && order.expiresAt > now) return ['pay', 'cancel'];
  if (order.status === 'paid' && order.paidAt && refundableUntil(order.paidAt) > now) return ['refund'];
  return [];
}

export const refundableUntil = (paidAt: Date): Date => new Date(paidAt.getTime() + refundWindowMs);

const emailStatus = { pending: 'pending', published: 'pending', done: 'sent', failed: 'failed' } as const;

export function toOrderDto(order: OrderWithDetails, now = new Date()) {
  const emailEvent = order.outboxEvents[0];
  return {
    id: order.id,
    number: order.number,
    status: order.status,
    customerEmail: order.customerEmail,
    currency: order.currency,
    deliveryCountry: order.deliveryCountry,
    vatRateBps: order.vatRateBps,
    coupon: order.couponCode
      ? { code: order.couponCode, discountBps: order.couponDiscountBps, category: order.couponCategory }
      : null,
    lines: order.lines.map((l) => ({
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
    totals: {
      subtotalMinor: order.subtotalMinor,
      discountMinor: order.discountMinor,
      netMinor: order.netMinor,
      vatMinor: order.vatMinor,
      totalMinor: order.totalMinor,
    },
    createdAt: order.createdAt,
    expiresAt: order.expiresAt,
    paidAt: order.paidAt,
    cancelledAt: order.cancelledAt,
    expiredAt: order.expiredAt,
    refundRequestedAt: order.refundRequestedAt,
    refundedAt: order.refundedAt,
    refundableUntil: order.paidAt ? refundableUntil(order.paidAt) : null,
    paymentAttempts: order.paymentAttempts.map((a) => ({
      id: a.id,
      outcome: a.outcome,
      amountMinor: a.amountMinor,
      failureReason: a.failureReason,
      createdAt: a.createdAt,
    })),
    confirmationEmail: emailEvent ? { status: emailStatus[emailEvent.status], attempts: emailEvent.attempts } : null,
    availableActions: availableActions(order, now),
  };
}

export type OrderDto = ReturnType<typeof toOrderDto>;
