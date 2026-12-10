# Production readiness

What I'd do before real customers use this, roughly in priority order.

## Must have

1. **Authentication and authorisation.** Customers sign in, orders are scoped to the signed-in customer, and order ids alone grant nothing. Admin endpoints (resend email, retry refund) sit behind staff auth.
2. **A real payment provider.** Create a payment intent at checkout. Mark the order paid from the provider's webhook, verified by signature and deduplicated by event id, through the same conditional `paid` transition. Handle a charge that succeeds after expiry with an automatic refund. Add a nightly reconciliation job that compares provider records with our orders.
3. **A real refund call** that passes the outbox event id as the provider's idempotency key, plus an alert for refunds stuck in `refund_pending`.
4. **Managed infrastructure.** Postgres with automated backups, point-in-time recovery and a read replica for the order list. Redis with persistence and `maxmemory-policy noeviction`, which BullMQ requires. Secrets in a secret manager, not `.env`.
5. **Deployment.** API and worker as separate container deployments. API autoscales on CPU and latency; worker on queue depth. Migrations run once per release, before the new code starts. Rolling deploys with graceful shutdown (already wired via Nest shutdown hooks, so in-flight jobs finish).

## Operations

- **Monitoring and alerts:** API latency and error rate, queue depth and job failures per queue, outbox lag (oldest pending event), count of `failed` outbox events, overdue `awaiting_payment` orders (would mean expiry is broken), and refunds stuck in `refund_pending`.
- **Structured JSON logs** with request id and order id, and tracing across API → queue → worker.
- **An admin view** for failed emails and refunds, replacing the `outbox:retry` script.
- **Rate limiting** per customer once there is auth (per-IP limits in Redis are already in place, with `TRUST_PROXY` set behind the load balancer), a cap on open orders per customer, and security headers (helmet).
- **Data retention:** archive or delete old idempotency keys (already purged after 24h) and processed outbox rows.

## Scaling, when needed

- The API is stateless. Add instances.
- Workers scale by queue. Email and refunds can get their own worker pools with their own concurrency.
- A very hot product row could become a contention point for stock updates. If that happens, options are sharded stock counters or a reservation table. Not needed at this scale.
- Replace outbox polling with `LISTEN/NOTIFY` or CDC if event volume grows.
- Partition `orders` by date once the table gets large.

## Compliance

- VAT rates come from configuration. A real shop would source them from a tax service and keep the rate history (the rate is already snapshotted on each order).
- GDPR: retention policy for customer emails and order data, and handling of data-subject requests.
- PCI scope stays minimal as long as card data never touches our servers (hosted payment fields).
