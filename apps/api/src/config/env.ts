import 'dotenv/config';
import { z } from 'zod';

const EnvSchema = z.object({
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  SMTP_HOST: z.string().default('localhost'),
  SMTP_PORT: z.coerce.number().int().default(1025),
  MAIL_FROM: z.string().default('Fena Shop <orders@fena.local>'),
  API_PORT: z.coerce.number().int().default(3000),
  ORDER_EXPIRY_SECONDS: z.coerce.number().int().positive().default(600),
  REFUND_WINDOW_DAYS: z.coerce.number().int().positive().default(14),
  VAT_RATE_BPS_GB: z.coerce.number().int().min(0).default(2000),
  VAT_RATE_BPS_IE: z.coerce.number().int().min(0).default(2300),
  EMAIL_FAILURE_RATE: z.coerce.number().min(0).max(1).default(0),
  // Rate limits per client IP, per minute (shared across API instances via Redis).
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(300),
  RATE_LIMIT_CHECKOUT_PER_MINUTE: z.coerce.number().int().positive().default(10),
  RATE_LIMIT_LOOKUP_PER_MINUTE: z.coerce.number().int().positive().default(20),
  /** Set to the number of proxies in front of the API (e.g. 1 behind a load balancer) so the client IP is used. */
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),
  REFUND_PROCESSING_MS: z.coerce.number().int().min(0).default(3000),
});

export type Env = z.infer<typeof EnvSchema>;

/** Validated once at startup; a bad config fails fast instead of at first use. */
export const env: Env = EnvSchema.parse(process.env);
