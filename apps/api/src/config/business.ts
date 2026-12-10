import { env } from './env';

export type Country = 'GB' | 'IE';

/** Standard VAT rate per delivery country, in basis points. Configured, not hardcoded in pricing. */
export const vatRateBps: Record<Country, number> = {
  GB: env.VAT_RATE_BPS_GB,
  IE: env.VAT_RATE_BPS_IE,
};

export const orderExpiryMs = env.ORDER_EXPIRY_SECONDS * 1000;
export const refundWindowMs = env.REFUND_WINDOW_DAYS * 24 * 60 * 60 * 1000;
