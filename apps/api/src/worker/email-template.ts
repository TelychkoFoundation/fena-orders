import type { Prisma } from '../generated/prisma/client';
import { formatMoney, formatRate } from './money';

export type OrderForEmail = Prisma.OrderGetPayload<{ include: { lines: true; customer: true } }>;

const escape = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Order confirmation with the same breakdown as the order details page. */
export function renderOrderConfirmation(order: OrderForEmail): { subject: string; text: string; html: string } {
  const m = (minor: number) => formatMoney(minor, order.currency);
  const subject = `Order #${order.number} confirmed`;

  const rows = order.lines.map((l) => ({
    name: `${l.productName}${l.backorder ? ' (backorder)' : ''}`,
    qty: l.quantity,
    unit: m(l.unitPriceMinor),
    discount: l.discountMinor ? `−${m(l.discountMinor)}` : '',
    vat: m(l.vatMinor),
    total: m(l.totalMinor),
  }));
  const coupon = order.couponCode ? ` (coupon ${order.couponCode}, ${formatRate(order.couponDiscountBps ?? 0)})` : '';
  const summary: Array<[string, string]> = [
    ['Subtotal (excl. VAT)', m(order.subtotalMinor)],
    ...(order.discountMinor ? [[`Discount${coupon}`, `−${m(order.discountMinor)}`] as [string, string]] : []),
    ['Net', m(order.netMinor)],
    [`VAT ${formatRate(order.vatRateBps)} (${order.deliveryCountry})`, m(order.vatMinor)],
    ['Total paid', m(order.totalMinor)],
  ];

  const text = [
    `Hi ${order.customer.name},`,
    '',
    `Thank you for your order. Payment received for order #${order.number}.`,
    '',
    ...rows.map((r) => `${r.qty} × ${r.name} @ ${r.unit}${r.discount ? `, discount ${r.discount}` : ''}, VAT ${r.vat} = ${r.total}`),
    '',
    ...summary.map(([k, v]) => `${k}: ${v}`),
    '',
    'Fena Shop',
  ].join('\n');

  const td = 'style="padding:4px 8px;border-bottom:1px solid #eee"';
  const html = `<!doctype html><html><body style="font-family:sans-serif;color:#222">
<p>Hi ${escape(order.customer.name)},</p>
<p>Thank you for your order. Payment received for order <strong>#${order.number}</strong>.</p>
<table style="border-collapse:collapse">
<tr><th ${td} align="left">Product</th><th ${td}>Qty</th><th ${td} align="right">Unit</th><th ${td} align="right">Discount</th><th ${td} align="right">VAT</th><th ${td} align="right">Total</th></tr>
${rows.map((r) => `<tr><td ${td}>${escape(r.name)}</td><td ${td} align="center">${r.qty}</td><td ${td} align="right">${r.unit}</td><td ${td} align="right">${r.discount}</td><td ${td} align="right">${r.vat}</td><td ${td} align="right">${r.total}</td></tr>`).join('\n')}
</table>
<table style="margin-top:12px">
${summary.map(([k, v], i) => `<tr><td style="padding:2px 8px">${i === summary.length - 1 ? `<strong>${escape(k)}</strong>` : escape(k)}</td><td style="padding:2px 8px" align="right">${i === summary.length - 1 ? `<strong>${v}</strong>` : v}</td></tr>`).join('\n')}
</table>
<p>Fena Shop</p>
</body></html>`;

  return { subject, text, html };
}
