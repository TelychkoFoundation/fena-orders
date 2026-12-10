# Fena — Orders module

The Orders module for an existing shop: checkout with coupons and UK/IE VAT, simulated payments, a 10-minute payment window enforced on the server, an asynchronous confirmation email, and full refunds.

Stack: NestJS API and a separate worker process (same codebase), PostgreSQL with Prisma, Redis with BullMQ, React with Vite.

## Docs

- [Business decisions and assumptions](docs/DECISIONS.md): what I decided where the brief left room.
- [Architecture](docs/ARCHITECTURE.md): diagram, components, what is real, what is simulated, what production needs.
- [Technical decisions and limitations](docs/TECHNICAL_DECISIONS.md)
- [Production readiness](docs/PRODUCTION.md)
- [Data model and API](docs/DESIGN.md)
- [How I used AI](docs/AI_USAGE.md)

## Running it locally

You need Node.js 22+ and Docker.

```bash
npm install                              # also generates the Prisma client
cp apps/api/.env.example apps/api/.env
npm run setup                            # starts Postgres, Redis and Mailpit, migrates, seeds
npm run dev                              # runs the API (:3000), the worker and the web app (:5173)
```

Open http://localhost:5173. Confirmation emails land in Mailpit at http://localhost:8025.

The containers use ports 5433 (Postgres), 6380 (Redis), 1025 and 8025 (Mailpit), so they don't clash with anything already running on the default ports. They're bound to localhost only.

### Trying it out

Sign in with one of the seeded customers. There's no password, the brief puts authentication out of scope.

| Email | Country / currency | Coupons |
|---|---|---|
| alice@example.com | GB / GBP | `WELCOME10` (10%, whole order), `FURNITURE20` (20%, furniture), `SUMMER15` (expired) |
| sean@example.ie | IE / EUR | `TECH15` (15%, electronics), `LOYALTY12` (12.5%, whole order) |
| priya@example.com | GB / GBP | none |
| liam@example.ie | IE / EUR | `FURNITURE25` (25%, furniture) |

The catalogue includes a few awkward cases on purpose: a chair with 3 left, a bookshelf at zero stock that can be backordered, a keyboard that's sold out, and two products priced in only one currency.

A few things worth trying:

- Put the coupon on an order, then cancel it. The coupon becomes usable again. Pay for an order with it, and it's gone for good.
- Press "Simulate failed payment", then pay. The failed attempt stays in the order history.
- To watch expiry without waiting 10 minutes, set `ORDER_EXPIRY_SECONDS=30` in `apps/api/.env` and restart. The order expires even with the browser closed.
- To see email retries, set `EMAIL_FAILURE_RATE=0.7` (or `1` to exhaust them). The order stays paid either way. To resend failed emails, run `npm run outbox:retry -w apps/api -- --all-failed`.

There's no Postman collection. The endpoints are listed in [DESIGN.md](docs/DESIGN.md#http-api) and are easy to hit with curl:

```bash
curl -X POST localhost:3000/api/orders -H 'Content-Type: application/json' -H 'Idempotency-Key: demo-1' \
  -d '{"email":"alice@example.com","items":[{"productId":"5d1e2f3a-4b5c-4d6e-9f00-000000000006","quantity":2}]}'
```

## Tests

```bash
npm test          # unit and integration tests, about 5 seconds
npm run test:e2e  # browser tests, about 40 seconds
```

Both need the Docker services running (`npm run infra:up`). Neither touches the demo data. Integration tests use their own `fena_orders_test` database and Redis DB 1. E2E tests use `fena_orders_e2e`, Redis DB 2 and their own ports, so they can run while `npm run dev` is up. The first E2E run may need `npx playwright install chromium`.

Most of the suite is integration tests against real Postgres. The things that can actually go wrong here are concurrency problems, and mocking the database would hide exactly those. What's covered:

- **Pricing:** rounding edge cases, category coupons, IE VAT, and a test showing why VAT is rounded per line.
- **Checkout races:** ten parallel checkouts for three items in stock, five orders racing for one coupon, and the loser's stock being rolled back.
- **Status races:** double payment, payment vs. cancel, payment after the deadline before the expiry job has run, duplicate expiry jobs.
- **Expiry safety net:** the sweeper picks up an order whose delayed job was lost.
- **Email:** retries, giving up after five attempts without touching the paid order, manual resend, and duplicate deliveries.
- **Refunds:** the full async flow, plus the 14-day window.
- **Idempotency keys:** replay, concurrent duplicates, a reused key with a different body, and a failed request releasing its key.
- **Rate limits:** checkout and lookup limits, and a limit shared by two API instances.
- **End to end (Playwright, desktop and mobile):**
  - The whole flow in a real browser against the real API, worker and Mailpit: checkout with a coupon, a declined then a successful payment, the confirmation email arriving in the inbox, and a refund. Desktop runs as a GB customer and mobile as an IE customer, so both VAT rates and currencies are covered.
  - An order expiring with the browser closed, with its stock returned.

I also broke core rules in the code one at a time to confirm each one fails a test. Examples: letting payment ignore the deadline, reserving a coupon without checking it, keeping rate-limit counters per process, and stopping the order page from refreshing during a refund.

## Layout

```
apps/api/src
  orders/        pricing, order creation, status transitions (OrderLifecycle), HTTP endpoints
  worker/        expiry, outbox relay, email, refunds, periodic jobs
  main.ts        HTTP API entry point
  worker.ts      worker entry point (no HTTP server)
apps/api/prisma  schema, migrations, seed
apps/api/test    integration tests
apps/web/src     React app
```
