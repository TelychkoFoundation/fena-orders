# Architecture

## Production view

```mermaid
flowchart LR
    browser([Customer browser])
    cdn[CDN<br/>static React app]
    lb[Load balancer]
    api[API × N<br/>stateless HTTP]
    worker[Worker × N<br/>jobs, relay, schedules]
    pg[(PostgreSQL<br/>source of truth:<br/>orders, stock, coupons,<br/>outbox, idempotency keys)]
    redis[(Redis<br/>BullMQ queues,<br/>delayed jobs)]
    psp[Payment provider]:::sim
    mail[Email provider]:::sim

    browser --> cdn
    browser -->|/api| lb --> api
    api -->|transactions| pg
    api -->|schedule expiry job| redis
    redis -->|deliver jobs| worker
    worker -->|transitions, outbox polling| pg
    worker -->|publish outbox events| redis
    worker -->|send| mail
    worker -->|refund| psp
    api -.->|charge, in production| psp

    classDef sim stroke-dasharray: 5 5
```

Dashed boxes are simulated locally.

**API** handles HTTP only and keeps no state between requests, so it scales horizontally behind the load balancer. It validates and prices orders, reserves stock and coupons, runs payment, cancel and refund-request transitions, and writes outbox events in the same transaction as the state change.

**Worker** runs from the same codebase with a different entry point and no HTTP server. It can be scaled and deployed separately from the API, and a slow email provider never affects API latency. It runs:

- the delayed expiry job for each order;
- a sweeper every 30 seconds for any expiry job that went missing;
- the outbox relay, which moves events from Postgres to queues;
- the email sender and the refund processor;
- an hourly cleanup of old idempotency keys.

**PostgreSQL** is the source of truth for everything, including the outbox and idempotency keys. Correctness relies on its transactions and conditional updates, not on in-process locks, so any number of API and worker instances can run at once.

**Redis / BullMQ** handles delivery and timing: delayed jobs, retries with backoff, and periodic schedules. Redis also holds the rate-limit counters, so the limits are shared by all API instances. Losing Redis data delays work but doesn't lose it. The sweeper re-derives expiry from the database, and unpublished outbox events are still in Postgres.

## Key flows

**Checkout.** In one transaction the API decrements stock with a conditional `UPDATE` (always in product-id order, to avoid deadlocks), reserves the coupon with a conditional `UPDATE`, and inserts the order with a price snapshot. After the commit it schedules a delayed job at `expires_at`. If Redis is down, the order is still created and the sweeper expires it later.

**Payment vs. expiry.** Both are `UPDATE orders … WHERE status = 'awaiting_payment'`, and both compare `expires_at` with the database clock. Whichever commits first wins, and the other affects zero rows. A payment that arrives after the deadline is rejected even if the expiry job hasn't run yet.

```mermaid
sequenceDiagram
    participant B as Browser
    participant A as API
    participant P as Postgres
    participant R as Relay (worker)
    participant Q as BullMQ
    participant E as Email job (worker)
    participant M as Email provider

    B->>A: POST /orders/:id/payments
    A->>P: BEGIN, mark paid if awaiting and not expired,<br/>consume coupon, insert outbox event, COMMIT
    A-->>B: 201 paid (no waiting for email)
    loop every second
        R->>P: pending events (FOR UPDATE SKIP LOCKED)
        R->>Q: add job (jobId = event id)
        R->>P: mark published
    end
    Q->>E: deliver job
    E->>M: send
    alt success
        E->>P: event done
    else failure
        E->>P: record error, retry with backoff
        Note over E,P: after 5 attempts: event failed,<br/>kept for manual resend, order stays paid
    end
```

**Refund.** The API moves the order from `paid` to `refund_pending` and writes a `refund.requested` outbox event. The worker calls the provider and then moves the order to `refunded`, restocks the items and decrements the customer's completed-orders count. Payment providers handle refunds asynchronously too, so the state machine already has the shape a real integration needs.

## What's real, what's simulated, what's missing

| Part | Local implementation | For production |
|---|---|---|
| API, worker, DB schema, queues | Real: same code, same queues and jobs | Containers, autoscaling, separate API and worker deployments |
| Expiry (delayed job + sweeper) | Real | Unchanged |
| Outbox, retries, idempotency | Real | Alerting on failed outbox events, an admin view for resending |
| Payment | Simulated: a button picks success or failure | Provider integration (e.g. Stripe) with webhooks driving the same `paid` transition, and a reconciliation job |
| Refund provider call | Simulated: a configurable delay | Real provider call, with the outbox event id as its idempotency key |
| Email | Real SMTP to Mailpit; failures injectable | Transactional email provider (SES, Postmark), bounce handling |
| Auth | None (out of scope); a customer is identified by email | Customer authentication; orders scoped to the signed-in customer |
| Postgres / Redis | Single containers | Managed Postgres with backups and a replica, managed Redis with persistence, no eviction |
| Observability | Logs to stdout | Structured logs, metrics (queue depth, outbox lag, expiry lag), tracing, alerts |

More in [PRODUCTION.md](PRODUCTION.md).
