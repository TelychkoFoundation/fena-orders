import type { Customer, Order, OrderRequest, OrderSummary, PaymentAttempt, Product, Quote } from './types';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init: RequestInit & { idempotencyKey?: string } = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (init.body) headers['Content-Type'] = 'application/json';
  if (init.idempotencyKey) headers['Idempotency-Key'] = init.idempotencyKey;

  let res: Response;
  try {
    res = await fetch(`/api${path}`, { ...init, headers });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Cannot reach the server. Check your connection and try again.');
  }
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const err = body?.error ?? {};
    throw new ApiError(res.status, err.code ?? 'HTTP_ERROR', err.message ?? res.statusText, err.details);
  }
  return body as T;
}

const json = (data: unknown) => JSON.stringify(data);

export const api = {
  lookupCustomer: (email: string) => request<Customer>(`/customers/lookup?email=${encodeURIComponent(email)}`),
  products: (currency: string) => request<{ items: Product[] }>(`/products?currency=${currency}`),
  quote: (body: OrderRequest) => request<Quote>('/orders/quote', { method: 'POST', body: json(body) }),
  createOrder: (body: OrderRequest, idempotencyKey: string) =>
    request<Order>('/orders', { method: 'POST', body: json(body), idempotencyKey }),
  listOrders: (email: string, cursor?: string) =>
    request<{ items: OrderSummary[]; nextCursor: string | null }>(
      `/orders?email=${encodeURIComponent(email)}&limit=20${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
    ),
  order: (id: string) => request<Order>(`/orders/${encodeURIComponent(id)}`),
  pay: (id: string, outcome: 'success' | 'failure', idempotencyKey: string) =>
    request<{ attempt: PaymentAttempt; order: Order }>(`/orders/${encodeURIComponent(id)}/payments`, {
      method: 'POST',
      body: json(outcome === 'failure' ? { outcome, failureReason: 'card_declined' } : { outcome }),
      idempotencyKey,
    }),
  cancel: (id: string) => request<Order>(`/orders/${encodeURIComponent(id)}/cancel`, { method: 'POST' }),
  refund: (id: string, idempotencyKey: string) =>
    request<Order>(`/orders/${encodeURIComponent(id)}/refund`, { method: 'POST', idempotencyKey }),
};

/** Customer-facing wording for API error codes. */
export function errorMessage(err: unknown): string {
  if (!(err instanceof ApiError)) return 'Something went wrong. Please try again.';
  switch (err.code) {
    case 'CUSTOMER_NOT_FOUND':
      return 'We could not find a customer with this email.';
    case 'INSUFFICIENT_STOCK':
      return 'Some items no longer have enough stock. Please reduce the quantity.';
    case 'PRODUCT_UNAVAILABLE_IN_CURRENCY':
      return 'Some items are not sold in your currency.';
    case 'COUPON_NOT_FOUND':
      return 'This coupon code is not valid for your account.';
    case 'COUPON_EXPIRED':
      return 'This coupon has expired.';
    case 'COUPON_UNAVAILABLE':
      return 'This coupon has already been used or is held by another open order.';
    case 'COUPON_NOT_APPLICABLE':
      return `This coupon applies only to ${err.details?.category ?? 'other'} products.`;
    case 'TOO_MANY_REQUESTS':
      return 'Too many attempts. Please wait a minute and try again.';
    case 'REFUND_WINDOW_CLOSED':
      return err.message;
    case 'INVALID_STATE':
      return err.details?.status === 'expired'
        ? 'This order has expired. Please place a new order.'
        : 'This action is no longer available for this order.';
    default:
      return err.message;
  }
}
