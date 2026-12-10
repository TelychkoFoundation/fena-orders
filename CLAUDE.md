# Fena — Orders Module (Full-Stack Assessment)

The original brief is at `~/Downloads/Fena — Full-Stack Engineering Assessment.pdf`. Don't commit it.
Business decisions and assumptions are in `docs/DECISIONS.md`, which is the source of truth for business rules.

## Language
- Write code, comments, commits and all docs in English. The docs are submitted to Fena.

## Task in short
Build the Orders module for an existing e-commerce app. Customers and products already exist and come as seed data. Authentication and management of customers and products are out of scope.

Features:
- Create an order: several products, customer email, optional coupon, VAT for GB/IE, full breakdown shown to the customer.
- Simulate successful and failed payments.
- Expire an unpaid order 10 minutes after creation. This must run on the server and not depend on the browser.
- Send a confirmation email after payment, asynchronously and with retries. It must not delay or affect payment.
- Full refund of a paid order, simulated.
- Order list, order details, statuses and the actions available for the current status.

## Stack (agreed)
- **API:** NestJS (TypeScript).
- **Worker:** separate process from the same codebase, so it can be scaled on its own.
- **DB:** PostgreSQL + Prisma 7 (`prisma-client` generator → `apps/api/src/generated/prisma`, CJS, `@prisma/adapter-pg`). CHECK constraints live in a hand-written migration.
- **Queue / scheduler:** Redis + BullMQ (delayed jobs, retries with backoff).
- **Frontend:** React + Vite, responsive (mobile and desktop).
- **Local run:** docker-compose for Postgres (:5433), Redis (:6380) and Mailpit (SMTP :1025, UI :8025), plus npm workspaces. Env lives in `apps/api/.env` (copy of `.env.example`).

## Planned layout
```
apps/api      NestJS: HTTP API (main.ts) + worker entrypoint (worker.ts)
apps/web      React + Vite
docs/         DECISIONS, DESIGN (data model, API), ARCHITECTURE, TECHNICAL_DECISIONS, PRODUCTION, AI_USAGE
docker-compose.yml
```

## Core engineering rules
- Money is stored as integer minor units, never floats.
- VAT is rounded per line, half-up.
- Price, VAT rate and discount are snapshotted on the order.
- Status transitions are conditional updates (`UPDATE ... WHERE status = <expected>`), which makes them idempotent and safe with multiple instances and concurrent requests. The first committed transition wins, e.g. payment vs. expiry.
- Stock and coupon reservation happen in the order-creation transaction, using atomic updates or row locks. Both are released on expiry or cancellation.
- Expiry has two mechanisms:
  - a BullMQ delayed job, scheduled when the order is created;
  - a periodic sweeper that catches anything the delayed job missed (restarts, lost jobs).
- Email uses the transactional outbox pattern:
  1. The payment transaction writes the event to the outbox.
  2. A relay publishes it to the queue.
  3. The worker sends it with retries.
  4. If retries run out, the event is marked as failed and kept for manual resend.
- Refund is asynchronous: `refund_pending` → `refunded`, handled by the worker.
- Write endpoints (create order, pay, refund) accept an `Idempotency-Key` header.

## Deliverables (from the brief)
- GitHub repo
- Setup instructions
- High-level production architecture diagram, stating what is implemented, what is simulated and what is needed for prod
- Technical decisions, assumptions and limitations
- Automated tests: choice of scenarios matters more than coverage
- Production-readiness notes
- AI-assisted development summary with example prompts

The brief asks for **concise** docs.

## Status
- [x] Requirements analysis, clarifying questions, business decisions (`docs/DECISIONS.md`)
- [x] Data model and API contract (`docs/DESIGN.md`)
- [x] Project scaffold (workspaces, docker-compose, seed)
- [x] Orders: creation and pricing (quote, create with reservation, list, details, idempotency)
- [x] Payments, expiry, email, refunds (OrderLifecycle, worker processors, outbox relay, `outbox:retry` script)
- [x] Frontend (shop + live quote, orders list, order details with actions; checked in Chrome at 1280px and 390px)
- [x] Tests (53: pricing unit + integration on real Postgres: races, expiry/sweeper, outbox/email retries, refunds, idempotency; mutation-checked)
- [x] Docs: README, ARCHITECTURE (mermaid, render-checked), TECHNICAL_DECISIONS, PRODUCTION, AI_USAGE
