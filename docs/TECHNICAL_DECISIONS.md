# Technical decisions

Business rules (VAT rounding, coupons, stock, refund window) are in [DECISIONS.md](DECISIONS.md). This file covers how the system is built and why.

## Stack

**NestJS API plus a separate worker from the same codebase.** The brief points at work that happens without a request (expiry) and parts with different load (HTTP vs. email). Two entry points, `main.ts` and `worker.ts`, share the domain code but deploy and scale separately. I didn't split into microservices: one codebase and one database are easier to run, and nothing here needs independent ownership.

**PostgreSQL.** Orders, stock and coupons are relational data with strict invariants, and the concurrency story depends on transactions, row locks and `SKIP LOCKED`. I also added CHECK constraints (e.g. stock can't go negative unless backorder is allowed) so the database rejects a bad state even if the code has a bug.

**Prisma.** It gives typed queries and migrations for the CRUD parts. The status transitions and stock updates are raw SQL inside Prisma transactions, because they need `UPDATE … WHERE … RETURNING` and the database clock, and I'd rather have them visible in the code.

**Redis + BullMQ.** I needed delayed jobs (expire at exactly `created_at + 10 min`), retries with backoff, and periodic jobs that run once across many workers. BullMQ does all three. A plain cron would make expiry up to one interval late. Postgres-only queues (pg-boss, graphile-worker) would also work and remove a component, which is a reasonable alternative. I went with the more common setup.

**React + Vite + TanStack Query.** A small SPA. TanStack Query handles caching and polling, which the order page needs while the worker changes state in the background.

## Correctness under concurrency

All status changes go through one class, `OrderLifecycle`. Each transition is a single conditional statement:

```sql
UPDATE orders SET status = 'paid', paid_at = now()
 WHERE id = $1 AND status = 'awaiting_payment' AND expires_at > now()
RETURNING customer_id, total_minor
```

If it returns no row, someone else got there first. The side effects (consume coupon, bump counters, write the outbox event) run in the same transaction and only for the winner. This handles double clicks, payment racing expiry, duplicate jobs and any number of instances, without distributed locks.

I used the database clock (`now()`) on purpose: two API instances with skewed clocks still agree on whether an order expired.

Stock is reserved with `UPDATE products SET in_stock = in_stock - q WHERE … AND (in_stock >= q OR allow_selling_when_out_of_stock)`. Rows are always touched in product-id order, during checkout and during release, so two transactions can't deadlock on each other.

## Expiry: two mechanisms

The primary path is a BullMQ delayed job per order, so expiry happens on time. The sweeper runs every 30 seconds and expires anything overdue. It covers jobs lost to a Redis failure, an enqueue that failed after the order was committed, or workers that were down. Both paths call the same idempotent transition, so running both is harmless.

## Email: transactional outbox

Sending the email inside the payment request would make payment depend on the email provider. Publishing to the queue after commit would lose the email if the process crashed in between. So the payment transaction inserts an `outbox_events` row, a relay publishes pending rows to BullMQ, and the worker sends with five retries and exponential backoff. When retries run out, the row is marked `failed` and stays in the table for a manual resend. The order never changes because of email.

Delivery is at-least-once. A duplicate is possible only if the email went out and the worker died before recording it. The `Message-ID` is the event id, so duplicates can be recognised.

## Idempotency keys

`POST /orders`, `/payments` and `/refund` accept `Idempotency-Key`. The key is claimed with `INSERT … ON CONFLICT DO NOTHING` in Postgres, which works across instances. The response is stored, and a retry gets the same response back. If a request fails, its key is released so the client can retry. The state machine still prevents double effects even without a key, so the key is mainly about giving the client a consistent response.

## Money

Integer minor units everywhere, percentages as basis points, half-up rounding per line with integer arithmetic only. A product's price, the VAT rate and the coupon are copied onto the order, so later catalogue changes don't alter past orders.

## Testing approach

The risky parts are concurrency and failure handling, so most tests are integration tests against a real Postgres: parallel checkouts, racing transitions, lost jobs, failing email. Worker logic is called directly with fake jobs instead of waiting for BullMQ timers, which keeps the suite fast (about 5 seconds) and deterministic. To check that the tests catch real bugs, I removed core guards one at a time and confirmed each made a test fail.

On top of that, two Playwright tests run the real system (API, worker, Postgres, Redis, Mailpit) in a browser at desktop and mobile sizes. One covers the full purchase-to-refund flow. The other covers expiry with the browser closed. E2E stays deliberately small: the edge cases live in the faster integration tests, and the browser tests prove the pieces work together.

Not covered: BullMQ's own scheduling and retry timing, which I treat as a dependency.

## Known limitations

- **No authentication.** Anyone who knows a customer's email can see their orders, and anyone with an order id can act on it. This is a conscious scope decision from the brief, not an oversight.
- **Rate limits are per IP only.** Order creation is limited to 10 per minute and customer lookup to 20 per minute. The counters live in Redis, so the limits hold across API instances, and if Redis is down the limits are skipped rather than blocking checkout. A distributed script could still hold stock for 10 minutes at a time. With auth, I'd add per-customer limits and a cap on open `awaiting_payment` orders per customer. Behind a load balancer, `TRUST_PROXY` must be set so the client IP is used.
- **Idempotency keys are scoped by method and path, not by caller**, because there is no caller identity. A key collision between two clients ends in a 422, never in one client seeing another's response (the stored response is only replayed for an identical body).
- **Payments are simulated.** A real provider adds webhooks and the "charged, but the webhook arrived after expiry" case, which needs an automatic refund. The current state machine rejects late payments and has no such compensation yet.
- **A refund that exhausts its retries** leaves the order in `refund_pending`. It's visible in the outbox table, but there's no alert or admin screen.
- **Single currency per customer and no currency conversion**, as in the existing data model.
- **The outbox relay polls every second.** Fine at this scale. At higher volume I'd use `LISTEN/NOTIFY` or CDC (e.g. Debezium).
- **The relay holds a database transaction while it enqueues to Redis** (up to 50 events). Acceptable for a batch this small, but worth revisiting under load.
- **Idempotent replays return the same JSON content, with keys possibly reordered**, because responses are stored as `jsonb`.
- **The order list only filters by customer.** There's no admin view across customers.
