import { money, percent } from '../format';
import type { Quote } from '../types';

/** Lines and totals, identical for the checkout preview, the order page and the email. */
export function Breakdown({ quote }: { quote: Quote }) {
  const m = (minor: number) => money(minor, quote.currency);
  const { totals, coupon } = quote;

  return (
    <div className="breakdown">
      <table className="lines">
        <thead>
          <tr>
            <th>Product</th>
            <th className="num">Qty</th>
            <th className="num">Unit (excl. VAT)</th>
            <th className="num">Discount</th>
            <th className="num">VAT</th>
            <th className="num">Total</th>
          </tr>
        </thead>
        <tbody>
          {quote.lines.map((l) => (
            <tr key={l.productId}>
              <td data-label="Product">
                {l.productName}
                {l.backorder && <span className="tag warn">Backorder</span>}
              </td>
              <td data-label="Qty" className="num">{l.quantity}</td>
              <td data-label="Unit (excl. VAT)" className="num">{m(l.unitPriceMinor)}</td>
              <td data-label="Discount" className="num">{l.discountMinor ? `−${m(l.discountMinor)}` : '—'}</td>
              <td data-label="VAT" className="num">{m(l.vatMinor)}</td>
              <td data-label="Total" className="num strong">{m(l.totalMinor)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <dl className="totals">
        <dt>Subtotal (excl. VAT)</dt>
        <dd>{m(totals.subtotalMinor)}</dd>
        {totals.discountMinor > 0 && (
          <>
            <dt>
              Discount{coupon && ` · ${coupon.code} (${percent(coupon.discountBps)}${coupon.category ? `, ${coupon.category}` : ''})`}
            </dt>
            <dd>−{m(totals.discountMinor)}</dd>
          </>
        )}
        <dt>Net</dt>
        <dd>{m(totals.netMinor)}</dd>
        <dt>VAT {percent(quote.vatRateBps)} ({quote.deliveryCountry})</dt>
        <dd>{m(totals.vatMinor)}</dd>
        <dt className="grand">Total</dt>
        <dd className="grand">{m(totals.totalMinor)}</dd>
      </dl>
    </div>
  );
}
