# Data Model & API Contract

Business rules live in [DECISIONS.md](DECISIONS.md). This file defines how they map to tables, states and endpoints.

## Conventions
- Money: integer minor units (`*Minor`), currency stored on the order.
- Rates: integer basis points (`2000` = 20%). Discount percentages from seed data are converted to basis points, so no floats are used in pricing.
- Rounding: half-up per line, `round(amount * bps / 10000)`.
- IDs: UUID. Orders also get a human-readable sequential `number`.
- Timestamps: `timestamptz`, UTC.

## Order lifecycle

A single `status` column drives the order. Order and payment lifecycles are 1:1 in this scope, so one state machine avoids impossible combinations (e.g. "cancelled + paid").

```
                 pay (success, before expiresAt)
awaiting_payment ───────────────────────────────▶ paid ──refund──▶ refund_pending ──worker──▶ refunded
   │   │   ▲
   │   │   └─ pay (failure): attempt recorded, status unchanged
   │   └─ cancel (customer) ──▶ cancelled
   └─ expiresAt reached (delayed job / sweeper) ──▶ expired
```

Every transition is `UPDATE orders SET status = :to WHERE id = :id AND status = :from [AND extra guard]`. Zero affected rows means another transition won; side effects run only in the transaction that won.

| Transition | Guard | Side effects in the same transaction |
|---|---|---|
| → `paid` | `expires_at > now()` | coupon `reserved → used`; `completedOrdersCount++`; payment attempt row; outbox `order.paid` |
| → `expired` | `expires_at <= now()` | release stock; release coupon; `abandonedOrdersCount++` |
| → `cancelled` | — | release stock; release coupon; `abandonedOrdersCount++` |
| → `refund_pending` | `paid_at > now() - refund window` | outbox `refund.requested` |
| → `refunded` | — | restock; `completedOrdersCount--` |

`availableActions` is computed on the server and returned with each order: `pay`, `cancel` for `awaiting_payment`; `refund` for `paid` within the window; nothing otherwise.

## Tables

**customers** (seed) — `id`, `name`, `email` (unique, stored lower-cased), `delivery_country` (`GB`|`IE`), `order_currency` (`GBP`|`EUR`), `completed_orders_count`, `abandoned_orders_count`.

**discount_coupons** (seed; normalised out of `customer.discountCoupons`) — `id`, `customer_id`, `code` (stored upper-cased, unique per customer), `expired`, `discount_bps`, `category` (`furniture`|`electronics`|null), `state` (`available`|`reserved`|`used`), `order_id` (order that holds or used it).

**products** (seed) — `id`, `name`, `short_description`, `in_stock` (may go negative for backorder), `allow_selling_when_out_of_stock`, `category`, `price_gbp_minor?`, `price_eur_minor?`.

**orders** — `id`, `number`, `customer_id`, `customer_email`, `delivery_country`, `currency`, `status`, `vat_rate_bps`, coupon snapshot (`coupon_id?`, `coupon_code?`, `coupon_discount_bps?`, `coupon_category?`), totals (`subtotal_minor`, `discount_minor`, `net_minor`, `vat_minor`, `total_minor`), `expires_at`, `paid_at?`, `cancelled_at?`, `expired_at?`, `refund_requested_at?`, `refunded_at?`, `created_at`, `updated_at`.
Index: `(status, expires_at)` for the sweeper; `(customer_id, created_at desc)` for the list.

**order_lines** — `id`, `order_id`, `product_id`, snapshot (`product_name`, `category`, `unit_price_minor`), `quantity`, `subtotal_minor`, `discount_minor`, `net_minor`, `vat_minor`, `total_minor`, `backorder` (stock was insufficient when reserved).

**payment_attempts** — `id`, `order_id`, `outcome` (`succeeded`|`failed`), `amount_minor`, `failure_reason?`, `created_at`.

**outbox_events** — `id`, `type` (`order.paid`|`refund.requested`), `order_id`, `payload` (jsonb), `status` (`pending`|`published`|`done`|`failed`), `attempts`, `last_error?`, `created_at`, `published_at?`, `processed_at?`.
Index: `(status, created_at)` for the relay.

**idempotency_keys** — `key`, `scope` (e.g. `POST /orders`), `request_hash`, `status` (`in_progress`|`completed`), `response_status?`, `response_body?`, `created_at`. PK `(scope, key)`; rows older than 24h are purged.

## Pricing (shared by quote and create)
For each line: `subtotal = unit_price × qty` → `discount = round(subtotal × coupon_bps)` if the coupon applies to the line's category (or to all lines when the coupon category is null) → `net = subtotal − discount` → `vat = round(net × vat_bps)` → `total = net + vat`. Order totals are sums of the line values.

## Reservation at order creation (one transaction)
1. Lines are merged by product and sorted by product id (consistent lock order, no deadlocks).
2. Stock per line: `UPDATE products SET in_stock = in_stock - :q WHERE id = :id AND (in_stock >= :q OR allow_selling_when_out_of_stock) RETURNING …`. No row → `INSUFFICIENT_STOCK`. Stock below the requested quantity marks the line as `backorder`. The line is re-priced from the returned row, so the snapshot is exactly what was reserved. A CHECK constraint (`in_stock >= 0 OR allow_selling_when_out_of_stock`) backs this up at the database level.
3. Coupon: `UPDATE discount_coupons SET state = 'reserved', order_id = :order WHERE id = :id AND state = 'available' AND NOT expired`. No row → `COUPON_UNAVAILABLE`.
4. Insert order and lines. After commit, a BullMQ delayed job (`jobId = order id`) is scheduled for `expires_at`. The enqueue has a 2s timeout and never fails checkout; if it fails, the sweeper still expires the order.

Validation with clear error codes runs before the transaction (same code path as quote); the transaction re-checks with conditional updates, so a race produces `INSUFFICIENT_STOCK` / `COUPON_UNAVAILABLE` and rolls everything back.

## Background processing (worker process)
| Job | Trigger | Behaviour |
|---|---|---|
| `expire-order` | delayed job at `expires_at` (queue `order-expiry`) | conditional `→ expired`; no-op if already closed; retried if it fires a moment before the DB clock reaches `expires_at` |
| `sweep-expired-orders` | BullMQ job scheduler, every 30s (queue `maintenance`) | expires up to 100 overdue `awaiting_payment` orders the delayed jobs missed |
| `purge-idempotency-keys` | job scheduler, hourly | deletes keys older than 24h |
| outbox relay | in-process poll loop, every 1s | `SELECT … FOR UPDATE SKIP LOCKED` pending events → enqueue with `jobId = event id` → mark `published` (safe with several workers) |
| `send-order-confirmation` | `order.paid` (queue `email`) | renders email, sends via SMTP (Mailpit locally); 5 attempts, exponential backoff from 2s; marks event `done` or `failed` |
| `process-refund` | `refund.requested` (queue `refunds`) | simulated provider call (`REFUND_PROCESSING_MS`); conditional `refund_pending → refunded`; 5 attempts |

Delivery is at-least-once. Processors claim an attempt only while the event is `pending`/`published`, so a duplicate job for a `done` event is skipped. The outbox row (status, attempts, last error), not the BullMQ job, is the source of truth. Emails carry `Message-ID = event id` so duplicates can be recognised downstream.

Time checks in transitions use the database clock (`now()`), not the app clock, so instances with clock skew agree. If a payment or cancel arrives after `expires_at` but before the expiry job ran, the API expires the order on the spot and returns `INVALID_STATE` with `status: expired`.

Email failures can be injected with `EMAIL_FAILURE_RATE` to demonstrate retries. Failed events stay in `outbox_events` and can be re-queued with `npm run outbox:retry -w apps/api -- <eventId>` (or `--all-failed`).

## HTTP API
Base path `/api`. JSON. Errors use one shape:
```json
{ "error": { "code": "COUPON_UNAVAILABLE", "message": "…", "details": {} } }
```

| Method & path | Purpose | Success |
|---|---|---|
| `GET /customers/lookup?email=` | Name, country, currency for the checkout (coupon codes are not exposed) | 200 / 404 `CUSTOMER_NOT_FOUND` |
| `GET /products?currency=GBP` | Catalogue: net `unitPriceMinor` in that currency (`null` = not sold), `inStock`, `allowBackorder` | 200 |
| `POST /orders/quote` | Price an order without side effects | 200 breakdown |
| `POST /orders` ⚷ | Create order, reserve stock and coupon | 201 order |
| `GET /orders?email=&cursor=&limit=` | Customer's orders, newest first, keyset pagination on `(createdAt, id)` | 200 `{ items, nextCursor }` / 404 `CUSTOMER_NOT_FOUND` |
| `GET /orders/:id` | Details: lines, totals, status, payment attempts, email status, `availableActions` | 200 / 404 |
| `POST /orders/:id/payments` ⚷ | Simulated payment, body `{ "outcome": "success" \| "failure", "failureReason"?: "card_declined" \| "insufficient_funds" \| "expired_card" \| "authentication_failed" }`. A decline is a recorded outcome, not an HTTP error | 201 `{ attempt, order }` |
| `POST /orders/:id/cancel` | Cancel unpaid order | 200 order |
| `POST /orders/:id/refund` ⚷ | Request full refund | 202 order (`refund_pending`) |

⚷ = accepts `Idempotency-Key`. Same key + same body replays the stored response; same key + different body → 422 `IDEMPOTENCY_KEY_MISMATCH`; same key still in progress → 409 `IDEMPOTENCY_IN_PROGRESS`. Replays carry the `Idempotent-Replayed: true` header. If the handler fails, the key is released so the client can retry; keys are scoped by method and path.

Create / quote body:
```json
{ "email": "ann@example.com", "items": [{ "productId": "…", "quantity": 2 }], "couponCode": "SAVE10" }
```

Order response (shape shared by create, details and actions):
```json
{
  "id": "…", "number": 1042, "status": "awaiting_payment",
  "currency": "GBP", "deliveryCountry": "GB", "vatRateBps": 2000,
  "coupon": { "code": "SAVE10", "discountBps": 1000, "category": "furniture" },
  "lines": [{ "productId": "…", "productName": "Desk", "category": "furniture", "unitPriceMinor": 15000,
              "quantity": 2, "subtotalMinor": 30000, "discountMinor": 3000, "netMinor": 27000,
              "vatMinor": 5400, "totalMinor": 32400, "backorder": false }],
  "totals": { "subtotalMinor": 30000, "discountMinor": 3000, "netMinor": 27000, "vatMinor": 5400, "totalMinor": 32400 },
  "createdAt": "…", "expiresAt": "…", "paidAt": null, "cancelledAt": null, "expiredAt": null,
  "refundRequestedAt": null, "refundedAt": null, "refundableUntil": null,
  "paymentAttempts": [], "confirmationEmail": null,
  "availableActions": ["pay", "cancel"]
}
```
`confirmationEmail` is `{ "status": "pending" | "sent" | "failed", "attempts": n }` once the order is paid.

Error codes: `VALIDATION_ERROR` 400 (incl. merged quantity > 100), `CUSTOMER_NOT_FOUND` 422 on quote/create, 404 on lookup/list, `PRODUCT_NOT_FOUND` 422, `PRODUCT_UNAVAILABLE_IN_CURRENCY` 422, `INSUFFICIENT_STOCK` 409, `COUPON_NOT_FOUND` 422, `COUPON_EXPIRED` 422, `COUPON_UNAVAILABLE` 409 (reserved or used), `COUPON_NOT_APPLICABLE` 422, `ORDER_NOT_FOUND` 404, `INVALID_STATE` 409 (action not allowed for current status, incl. payment after expiry), `REFUND_WINDOW_CLOSED` 409, `TOO_MANY_REQUESTS` 429 (with `Retry-After`; per IP: 10 order creations and 20 customer lookups per minute, 300 requests per minute overall).

## Seed data
The brief describes the structures but ships no data, so `apps/api/prisma/seed.ts` provides a small set covering the edge cases: GB/GBP and IE/EUR customers; active, expired, category and whole-order coupons; products with low stock, zero stock with and without backorder, and a price in only one currency.
