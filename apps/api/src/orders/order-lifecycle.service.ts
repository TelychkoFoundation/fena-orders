import { Injectable, Logger } from '@nestjs/common';
import type { PaymentAttempt } from '../generated/prisma/client';
import { DomainError } from '../common/errors';
import { env } from '../config/env';
import { PrismaService } from '../prisma/prisma.service';

type Tx = Parameters<Parameters<PrismaService['$transaction']>[0]>[0];

/**
 * All order status transitions. Used by the API (pay, cancel, request refund)
 * and by the worker (expire, complete refund).
 *
 * Each transition is a conditional `UPDATE … WHERE status = <expected>` evaluated
 * with the database clock. Exactly one concurrent caller can win; side effects run
 * in the same transaction only for the winner. This is what makes payment vs expiry,
 * double clicks, retries and multiple instances safe.
 */
@Injectable()
export class OrderLifecycle {
  private readonly logger = new Logger(OrderLifecycle.name);

  constructor(private readonly prisma: PrismaService) {}

  /** Simulated payment. A failed attempt is recorded and the order stays open (DECISIONS.md #5). */
  async pay(orderId: string, outcome: 'success' | 'failure', failureReason?: string): Promise<PaymentAttempt> {
    const attempt = await this.prisma.$transaction(async (tx) => {
      if (outcome === 'failure') {
        // Lock the row so a failure cannot be recorded on an order that is expiring right now.
        const open = await tx.$queryRaw<{ total_minor: number }[]>`
          SELECT total_minor FROM orders
           WHERE id = ${orderId}::uuid AND status = 'awaiting_payment' AND expires_at > now()
             FOR UPDATE`;
        if (open.length === 0) return null;
        return tx.paymentAttempt.create({
          data: { orderId, outcome: 'failed', amountMinor: open[0].total_minor, failureReason: failureReason ?? 'card_declined' },
        });
      }

      const paid = await tx.$queryRaw<{ customer_id: string; total_minor: number }[]>`
        UPDATE orders SET status = 'paid', paid_at = now(), updated_at = now()
         WHERE id = ${orderId}::uuid AND status = 'awaiting_payment' AND expires_at > now()
        RETURNING customer_id, total_minor`;
      if (paid.length === 0) return null;
      const { customer_id: customerId, total_minor: amountMinor } = paid[0];

      // Coupon reserved at creation becomes permanently used (single-use, DECISIONS.md #2).
      await tx.discountCoupon.updateMany({ where: { orderId, state: 'reserved' }, data: { state: 'used' } });
      await tx.customer.update({ where: { id: customerId }, data: { completedOrdersCount: { increment: 1 } } });
      // Outbox: the email is sent later by the worker; payment never waits for it.
      await tx.outboxEvent.create({ data: { type: 'order_paid', orderId, payload: { orderId } } });
      return tx.paymentAttempt.create({ data: { orderId, outcome: 'succeeded', amountMinor } });
    });

    if (!attempt) throw await this.notAllowed(orderId, 'pay');
    return attempt;
  }

  async cancel(orderId: string): Promise<void> {
    const done = await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ customer_id: string }[]>`
        UPDATE orders SET status = 'cancelled', cancelled_at = now(), updated_at = now()
         WHERE id = ${orderId}::uuid AND status = 'awaiting_payment' AND expires_at > now()
        RETURNING customer_id`;
      if (rows.length === 0) return false;
      await this.releaseReservation(tx, orderId, rows[0].customer_id);
      return true;
    });
    if (!done) throw await this.notAllowed(orderId, 'cancel');
  }

  /**
   * Expires an unpaid order whose deadline has passed. Returns false if the order was
   * already paid/cancelled/expired or is not yet due (safe to call repeatedly).
   */
  async expire(orderId: string): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ customer_id: string }[]>`
        UPDATE orders SET status = 'expired', expired_at = now(), updated_at = now()
         WHERE id = ${orderId}::uuid AND status = 'awaiting_payment' AND expires_at <= now()
        RETURNING customer_id`;
      if (rows.length === 0) return false;
      await this.releaseReservation(tx, orderId, rows[0].customer_id);
      this.logger.log(`Order ${orderId} expired`);
      return true;
    });
  }

  /** Ids of overdue unpaid orders, oldest first. Used by the sweeper. */
  async findOverdue(limit: number): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT id FROM orders
       WHERE status = 'awaiting_payment' AND expires_at <= now()
       ORDER BY expires_at
       LIMIT ${limit}`;
    return rows.map((r) => r.id);
  }

  async requestRefund(orderId: string): Promise<void> {
    const windowDays = env.REFUND_WINDOW_DAYS;
    const done = await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string }[]>`
        UPDATE orders SET status = 'refund_pending', refund_requested_at = now(), updated_at = now()
         WHERE id = ${orderId}::uuid AND status = 'paid'
           AND paid_at > now() - make_interval(days => ${windowDays}::int)
        RETURNING id`;
      if (rows.length === 0) return false;
      await tx.outboxEvent.create({ data: { type: 'refund_requested', orderId, payload: { orderId } } });
      return true;
    });
    if (!done) throw await this.notAllowed(orderId, 'refund');
  }

  /** Called by the worker after the (simulated) provider confirmed the refund. Idempotent. */
  async completeRefund(orderId: string): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ customer_id: string }[]>`
        UPDATE orders SET status = 'refunded', refunded_at = now(), updated_at = now()
         WHERE id = ${orderId}::uuid AND status = 'refund_pending'
        RETURNING customer_id`;
      if (rows.length === 0) return false;
      await this.restock(tx, orderId);
      // The coupon is not returned on refund (DECISIONS.md).
      await tx.customer.update({
        where: { id: rows[0].customer_id },
        data: { completedOrdersCount: { decrement: 1 } },
      });
      this.logger.log(`Order ${orderId} refunded`);
      return true;
    });
  }

  /** Expiry and cancellation: give back stock and coupon, count the abandoned checkout. */
  private async releaseReservation(tx: Tx, orderId: string, customerId: string): Promise<void> {
    await this.restock(tx, orderId);
    await tx.discountCoupon.updateMany({
      where: { orderId, state: 'reserved' },
      data: { state: 'available', orderId: null },
    });
    await tx.customer.update({ where: { id: customerId }, data: { abandonedOrdersCount: { increment: 1 } } });
  }

  /** Same product-id lock order as order creation, so the two cannot deadlock. */
  private async restock(tx: Tx, orderId: string): Promise<void> {
    const lines = await tx.orderLine.findMany({ where: { orderId }, orderBy: { productId: 'asc' } });
    for (const line of lines) {
      await tx.$executeRaw`UPDATE products SET in_stock = in_stock + ${line.quantity} WHERE id = ${line.productId}::uuid`;
    }
  }

  /** Explains why a transition lost: not found, wrong status, deadline passed or refund window closed. */
  private async notAllowed(orderId: string, action: 'pay' | 'cancel' | 'refund'): Promise<DomainError> {
    const order = await this.prisma.order.findUnique({ where: { id: orderId }, select: { status: true, expiresAt: true } });
    if (!order) return new DomainError('ORDER_NOT_FOUND', 'Order not found');

    // Deadline passed but the expiry job has not run yet: expire now so the customer sees the real state.
    if (order.status === 'awaiting_payment' && (await this.expire(orderId))) {
      return new DomainError('INVALID_STATE', `Cannot ${action}: order has expired`, { status: 'expired' });
    }
    if (action === 'refund' && order.status === 'paid') {
      return new DomainError('REFUND_WINDOW_CLOSED', `Refunds are accepted within ${env.REFUND_WINDOW_DAYS} days of payment`);
    }
    return new DomainError('INVALID_STATE', `Cannot ${action} an order with status ${order.status}`, { status: order.status });
  }
}
