/**
 * Order pricing. Pure functions over integer minor units and basis points, no I/O,
 * shared by quote and order creation so the customer sees exactly what they pay.
 *
 * Per line: subtotal = unit × qty → discount (if coupon applies) → net → VAT on net → total.
 * Each step is rounded half-up per line; order totals are sums of line values.
 */

export type Category = 'furniture' | 'electronics';

export interface PricingLineInput {
  productId: string;
  unitPriceMinor: number;
  quantity: number;
  category: Category | null;
}

export interface PricingCoupon {
  discountBps: number;
  /** null = applies to every line. */
  category: Category | null;
}

export interface PricedLine extends PricingLineInput {
  subtotalMinor: number;
  discountMinor: number;
  netMinor: number;
  vatMinor: number;
  totalMinor: number;
}

export interface Totals {
  subtotalMinor: number;
  discountMinor: number;
  netMinor: number;
  vatMinor: number;
  totalMinor: number;
}

const BPS_DENOMINATOR = 10_000;

/**
 * amount × bps / 10000, rounded half-up. Integer-only: no floating-point drift.
 * Inputs are non-negative, so half-up and half-away-from-zero coincide.
 */
export function applyBps(amountMinor: number, bps: number): number {
  assertNonNegativeInt(amountMinor, 'amountMinor');
  assertNonNegativeInt(bps, 'bps');
  const product = amountMinor * bps;
  if (!Number.isSafeInteger(product)) throw new RangeError('Amount too large');
  return Math.floor((product + BPS_DENOMINATOR / 2) / BPS_DENOMINATOR);
}

export function couponAppliesTo(coupon: PricingCoupon, category: Category | null): boolean {
  return coupon.category === null || coupon.category === category;
}

export function priceLines(
  lines: PricingLineInput[],
  coupon: PricingCoupon | null,
  vatRateBps: number,
): { lines: PricedLine[]; totals: Totals } {
  const priced = lines.map((line): PricedLine => {
    assertNonNegativeInt(line.unitPriceMinor, 'unitPriceMinor');
    assertNonNegativeInt(line.quantity, 'quantity');
    const subtotalMinor = line.unitPriceMinor * line.quantity;
    const discountMinor = coupon && couponAppliesTo(coupon, line.category) ? applyBps(subtotalMinor, coupon.discountBps) : 0;
    const netMinor = subtotalMinor - discountMinor;
    const vatMinor = applyBps(netMinor, vatRateBps);
    return { ...line, subtotalMinor, discountMinor, netMinor, vatMinor, totalMinor: netMinor + vatMinor };
  });

  const totals = priced.reduce<Totals>(
    (acc, l) => ({
      subtotalMinor: acc.subtotalMinor + l.subtotalMinor,
      discountMinor: acc.discountMinor + l.discountMinor,
      netMinor: acc.netMinor + l.netMinor,
      vatMinor: acc.vatMinor + l.vatMinor,
      totalMinor: acc.totalMinor + l.totalMinor,
    }),
    { subtotalMinor: 0, discountMinor: 0, netMinor: 0, vatMinor: 0, totalMinor: 0 },
  );

  return { lines: priced, totals };
}

function assertNonNegativeInt(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`${name} must be a non-negative integer`);
}
