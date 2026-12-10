# Business Decisions & Assumptions

The requirements were intentionally incomplete. Clarifying questions were sent; the answer was:

> "Where business requirements are incomplete or multiple reasonable interpretations are possible, feel free to act as the Product Manager and make the business decision."

The decisions below were made in that role.

## Key decisions

### 1. VAT rounding: per line
VAT is calculated on each line's net amount (after discount) and rounded half-up to the minor unit. The order totals are sums of the line amounts.
*Why:* the breakdown the customer sees always adds up exactly, and refunds map cleanly to lines. UK (HMRC) and Irish (Revenue) rules both accept rounding per line.

### 2. Coupons are single-use
Once an order with the coupon is paid, the coupon can't be used again.
*Why:* this is the safest default for a percentage discount, because a reusable coupon creates unlimited financial exposure.

### 3. Coupons are reserved at order creation and consumed on payment
- Creating an order reserves the coupon, so it can't be applied to another open order.
- Successful payment marks the coupon as used.
- Expiry or cancellation releases the coupon back to the customer.

*Why:* the customer doesn't lose the coupon because of an abandoned checkout, and two pending orders can't both use the same coupon and then fail at payment.

### 4. Stock is reserved at order creation
- Stock is decremented atomically when the order is created.
- It is released on expiry or cancellation and restocked on refund.
- Products with `allowSellingWhenOutOfStock` can go below zero (backorder).

*Why:* the customer never pays for an item that sold out during checkout, and the 10-minute expiry limits how long stock stays blocked.

### 5. Payment retries are allowed until the order expires
A failed attempt is recorded but leaves the order open. There is no separate attempt limit; the 10-minute window is the only limit.
*Why:* failed payments are often temporary. The expiry window already limits abuse, and a real payment provider would add its own fraud controls.

### 6. Refunds can be requested within 14 days of payment
The period is configurable.
*Why:* this matches the 14-day cancellation right in UK and EU consumer law. There's no delivery tracking in scope, so the period starts at payment.

### 7. An order is abandoned if it was never paid and is now closed
That means expired, or cancelled by the customer before payment.
- Failed attempts alone are not abandonment, because the order is still open.
- Refunded orders are not abandoned. They decrement `completedOrdersCount`.

*Why:* the counter should reflect checkouts the customer started and never finished, not payment problems that were later resolved.

## Other assumptions

**Customer & market**
- The order uses the customer's profile `deliveryCountry` and `orderCurrency`. Neither can be changed at checkout.
- A product with no price in the customer's currency is shown as unavailable and rejected by the API. There is no currency conversion.
- A customer is identified by email only, matched case-insensitively after trimming. There is no authentication, which is out of scope. Anyone who knows an email can see that customer's orders; this is a known limitation.

**Pricing**
- VAT rates: GB 20%, IE 23%. They are configured, not hardcoded in the logic.
- Calculation order: line net → discount → VAT.
- The discount applies to the net (pre-VAT) amount.
- Prices, product names, categories, VAT rate and discount are snapshotted on the order at creation.

**Coupons**
- One coupon per order.
- A category coupon applies only to lines in that category. A coupon with `category: null` applies to the whole order.
- A category coupon on an order with no matching items is rejected.
- Expired coupons are rejected.
- A refund does not return the coupon.
- The coupon can't be added or changed after the order is created.

**Orders & stock**
- Quantity per line is an integer from 1 to 100.
- Duplicate product lines are merged.
- The customer can cancel an unpaid order before it expires.
- An expired order is final; the customer creates a new one.
- Out-of-stock items sold under `allowSellingWhenOutOfStock` are marked as "backorder" in the UI.

**Payments, notifications, refunds**
- The order expires 10 minutes after creation if unpaid.
- A payment that arrives after expiry is rejected. Whichever status transition is committed first wins.
- Refunds can be requested by the customer without approval. They are processed asynchronously: `refund_pending` → `refunded`.
- Only the order confirmation email is implemented, in English, with the same breakdown as the order details page. Emails for failed payments, expiry and refunds are possible next steps.
- An email that still fails after all retries is kept for manual resend. It never affects the payment or order status.

**Counters**
- `completedOrdersCount` is incremented on successful payment and decremented on refund.
- `abandonedOrdersCount` is incremented on expiry or cancellation.
- The counters are informational and don't drive any business rules.

**Order management**
- The order list is filtered by customer email. An admin view of all orders is out of scope.
