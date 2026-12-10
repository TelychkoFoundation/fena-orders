import { HttpStatus } from '@nestjs/common';

/** Error codes returned to clients. See docs/DESIGN.md. */
export const ErrorCodes = {
  VALIDATION_ERROR: HttpStatus.BAD_REQUEST,
  CUSTOMER_NOT_FOUND: HttpStatus.UNPROCESSABLE_ENTITY,
  PRODUCT_NOT_FOUND: HttpStatus.UNPROCESSABLE_ENTITY,
  PRODUCT_UNAVAILABLE_IN_CURRENCY: HttpStatus.UNPROCESSABLE_ENTITY,
  INSUFFICIENT_STOCK: HttpStatus.CONFLICT,
  COUPON_NOT_FOUND: HttpStatus.UNPROCESSABLE_ENTITY,
  COUPON_EXPIRED: HttpStatus.UNPROCESSABLE_ENTITY,
  COUPON_UNAVAILABLE: HttpStatus.CONFLICT,
  COUPON_NOT_APPLICABLE: HttpStatus.UNPROCESSABLE_ENTITY,
  ORDER_NOT_FOUND: HttpStatus.NOT_FOUND,
  INVALID_STATE: HttpStatus.CONFLICT,
  REFUND_WINDOW_CLOSED: HttpStatus.CONFLICT,
  IDEMPOTENCY_KEY_MISMATCH: HttpStatus.UNPROCESSABLE_ENTITY,
  IDEMPOTENCY_IN_PROGRESS: HttpStatus.CONFLICT,
} as const;

export type ErrorCode = keyof typeof ErrorCodes;

/** Expected business error. Mapped to `{ error: { code, message, details } }` by the exception filter. */
export class DomainError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
    readonly status: number = ErrorCodes[code],
  ) {
    super(message);
    this.name = 'DomainError';
  }
}
