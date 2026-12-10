const locales = { GBP: 'en-GB', EUR: 'en-IE' } as const;

/** 12345 GBP -> "£123.45". Display only; all arithmetic stays in minor units. */
export function formatMoney(minor: number, currency: 'GBP' | 'EUR'): string {
  return new Intl.NumberFormat(locales[currency], { style: 'currency', currency }).format(minor / 100);
}

export const formatRate = (bps: number): string => `${bps / 100}%`;
