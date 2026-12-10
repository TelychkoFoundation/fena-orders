import { describe, expect, it } from 'vitest';
import { applyBps, priceLines, type PricingLineInput } from './pricing';

const line = (over: Partial<PricingLineInput> = {}): PricingLineInput => ({
  productId: 'p1',
  unitPriceMinor: 1000,
  quantity: 1,
  category: null,
  ...over,
});

describe('applyBps (half-up rounding)', () => {
  it.each([
    [1999, 2000, 400], // 399.8 -> 400
    [1, 5000, 1], //       0.5 -> 1 (half rounds up)
    [3, 5000, 2], //       1.5 -> 2
    [1, 4999, 0], //       0.4999 -> 0
    [2333, 2300, 537], //  536.59 -> 537 (IE 23%)
    [0, 2000, 0],
  ])('%i × %i bps = %i', (amount, bps, expected) => {
    expect(applyBps(amount, bps)).toBe(expected);
  });

  it('rejects floats and negatives so money never becomes fractional', () => {
    expect(() => applyBps(10.5, 2000)).toThrow(RangeError);
    expect(() => applyBps(-1, 2000)).toThrow(RangeError);
  });
});

describe('priceLines', () => {
  it('computes GB VAT without a coupon', () => {
    const { lines, totals } = priceLines([line({ unitPriceMinor: 24900, quantity: 2 })], null, 2000);
    expect(lines[0]).toMatchObject({ subtotalMinor: 49800, discountMinor: 0, netMinor: 49800, vatMinor: 9960, totalMinor: 59760 });
    expect(totals.totalMinor).toBe(59760);
  });

  it('applies the discount before VAT', () => {
    const { lines } = priceLines([line({ unitPriceMinor: 10000 })], { discountBps: 1000, category: null }, 2000);
    // net 9000, VAT on discounted net = 1800 (not 2000)
    expect(lines[0]).toMatchObject({ discountMinor: 1000, netMinor: 9000, vatMinor: 1800, totalMinor: 10800 });
  });

  it('applies a category coupon only to matching lines', () => {
    const { lines, totals } = priceLines(
      [line({ productId: 'desk', unitPriceMinor: 10000, category: 'furniture' }), line({ productId: 'hub', unitPriceMinor: 3499, category: 'electronics' })],
      { discountBps: 2000, category: 'furniture' },
      2000,
    );
    expect(lines[0].discountMinor).toBe(2000);
    expect(lines[1].discountMinor).toBe(0);
    expect(totals.discountMinor).toBe(2000);
  });

  it('rounds VAT per line, so totals equal the sum of what the customer sees', () => {
    // Three lines of 1999 at 20%: per line 399.8 -> 400 each = 1200.
    // Rounding the order total once would give 1199.4 -> 1199; we deliberately do not.
    const { lines, totals } = priceLines(
      [line({ productId: 'a', unitPriceMinor: 1999 }), line({ productId: 'b', unitPriceMinor: 1999 }), line({ productId: 'c', unitPriceMinor: 1999 })],
      null,
      2000,
    );
    expect(lines.map((l) => l.vatMinor)).toEqual([400, 400, 400]);
    expect(totals.vatMinor).toBe(1200);
    expect(totals.totalMinor).toBe(lines.reduce((s, l) => s + l.totalMinor, 0));
  });

  it('handles fractional percentage coupons (12.5% = 1250 bps) on EUR with IE VAT', () => {
    const { lines } = priceLines([line({ unitPriceMinor: 2333, quantity: 3 })], { discountBps: 1250, category: null }, 2300);
    // subtotal 6999, discount 874.875 -> 875, net 6124, VAT 1408.52 -> 1409
    expect(lines[0]).toMatchObject({ subtotalMinor: 6999, discountMinor: 875, netMinor: 6124, vatMinor: 1409, totalMinor: 7533 });
  });

  it('keeps every invariant: net = subtotal − discount, total = net + vat', () => {
    const { lines, totals } = priceLines(
      [line({ unitPriceMinor: 8999, quantity: 7, category: 'furniture' }), line({ unitPriceMinor: 21999, quantity: 3, category: 'electronics' })],
      { discountBps: 1500, category: 'electronics' },
      2300,
    );
    for (const l of [...lines, totals]) {
      expect(l.netMinor).toBe(l.subtotalMinor - l.discountMinor);
      expect(l.totalMinor).toBe(l.netMinor + l.vatMinor);
    }
  });
});
