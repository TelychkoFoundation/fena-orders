// Mirrors the API contract in docs/DESIGN.md.
export type Currency = 'GBP' | 'EUR';
export type Country = 'GB' | 'IE';
export type Category = 'furniture' | 'electronics' | null;
export type OrderStatus = 'awaiting_payment' | 'paid' | 'expired' | 'cancelled' | 'refund_pending' | 'refunded';
export type OrderAction = 'pay' | 'cancel' | 'refund';

export interface Customer {
  name: string;
  email: string;
  deliveryCountry: Country;
  orderCurrency: Currency;
}

export interface Product {
  id: string;
  name: string;
  shortDescription: string;
  category: Category;
  currency: Currency;
  unitPriceMinor: number | null;
  inStock: number;
  allowBackorder: boolean;
}

export interface Line {
  productId: string;
  productName: string;
  category: Category;
  unitPriceMinor: number;
  quantity: number;
  subtotalMinor: number;
  discountMinor: number;
  netMinor: number;
  vatMinor: number;
  totalMinor: number;
  backorder: boolean;
}

export interface Totals {
  subtotalMinor: number;
  discountMinor: number;
  netMinor: number;
  vatMinor: number;
  totalMinor: number;
}

export interface CouponInfo {
  code: string;
  discountBps: number;
  category: Category;
}

export interface Quote {
  currency: Currency;
  deliveryCountry: Country;
  vatRateBps: number;
  coupon: CouponInfo | null;
  lines: Line[];
  totals: Totals;
}

export interface PaymentAttempt {
  id: string;
  outcome: 'succeeded' | 'failed';
  amountMinor: number;
  failureReason: string | null;
  createdAt: string;
}

export interface Order extends Quote {
  id: string;
  number: number;
  status: OrderStatus;
  customerEmail: string;
  createdAt: string;
  expiresAt: string;
  paidAt: string | null;
  cancelledAt: string | null;
  expiredAt: string | null;
  refundRequestedAt: string | null;
  refundedAt: string | null;
  refundableUntil: string | null;
  paymentAttempts: PaymentAttempt[];
  confirmationEmail: { status: 'pending' | 'sent' | 'failed'; attempts: number } | null;
  availableActions: OrderAction[];
}

export interface OrderSummary {
  id: string;
  number: number;
  status: OrderStatus;
  currency: Currency;
  totalMinor: number;
  lineCount: number;
  createdAt: string;
  expiresAt: string;
  paidAt: string | null;
}

export interface OrderRequest {
  email: string;
  items: Array<{ productId: string; quantity: number }>;
  couponCode?: string | null;
}
