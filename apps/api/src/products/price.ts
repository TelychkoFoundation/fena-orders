export type Currency = 'GBP' | 'EUR';

export function priceFor(p: { priceGbpMinor: number | null; priceEurMinor: number | null }, currency: Currency): number | null {
  return currency === 'GBP' ? p.priceGbpMinor : p.priceEurMinor;
}
