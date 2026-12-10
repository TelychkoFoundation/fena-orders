import type { Currency, OrderStatus } from './types';

const locales: Record<Currency, string> = { GBP: 'en-GB', EUR: 'en-IE' };

/** Display only; amounts stay in integer minor units everywhere else. */
export function money(minor: number, currency: Currency): string {
  return new Intl.NumberFormat(locales[currency], { style: 'currency', currency }).format(minor / 100);
}

export const percent = (bps: number) => `${bps / 100}%`;

export const dateTime = (iso: string) =>
  new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));

/**
 * The API has one status per order; the UI shows it as an order status and a payment status,
 * as the brief asks for both.
 */
export const statusView: Record<OrderStatus, { order: string; payment: string; tone: 'info' | 'ok' | 'muted' | 'warn' }> = {
  awaiting_payment: { order: 'Open', payment: 'Awaiting payment', tone: 'info' },
  paid: { order: 'Confirmed', payment: 'Paid', tone: 'ok' },
  expired: { order: 'Closed', payment: 'Expired', tone: 'muted' },
  cancelled: { order: 'Cancelled', payment: 'Not paid', tone: 'muted' },
  refund_pending: { order: 'Refund requested', payment: 'Refund pending', tone: 'warn' },
  refunded: { order: 'Refunded', payment: 'Refunded', tone: 'muted' },
};
