import { z } from 'zod';
import { EmailSchema } from '../common/zod';

export const MAX_QUANTITY = 100;
export const MAX_LINES = 50;

export const OrderRequest = z.object({
  email: EmailSchema,
  items: z
    .array(
      z.object({
        productId: z.uuid(),
        quantity: z.number().int().min(1).max(MAX_QUANTITY),
      }),
    )
    .min(1)
    .max(MAX_LINES),
  couponCode: z
    .string()
    .trim()
    .max(64)
    .optional()
    .nullable()
    .transform((v) => (v ? v.toUpperCase() : null)),
});
export type OrderRequest = z.infer<typeof OrderRequest>;

export const ListOrdersQuery = z.object({
  email: EmailSchema,
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const OrderIdParam = z.uuid();

export const PaymentRequest = z.object({
  outcome: z.enum(['success', 'failure']),
  /** Simulated decline reason, recorded on the failed attempt and shown to the customer, hence a fixed list. */
  failureReason: z.enum(['card_declined', 'insufficient_funds', 'expired_card', 'authentication_failed']).optional(),
});
