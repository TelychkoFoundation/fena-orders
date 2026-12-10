# Fena: Orders module

Take-home assessment: the Orders module for an existing shop. Customers and products are seed data. Authentication and customer/product management are out of scope.

All features and deliverables from the brief are done. Further work is maintenance: keep the code, tests and docs consistent with each other.

## Where things are

| What | Where |
|---|---|
| Business rules (source of truth) | `docs/DECISIONS.md` |
| Data model, state machine, HTTP API | `docs/DESIGN.md` |
| Architecture diagram, real vs. simulated | `docs/ARCHITECTURE.md` |
| Technical decisions, known limitations | `docs/TECHNICAL_DECISIONS.md` |
| Production readiness | `docs/PRODUCTION.md` |
| AI usage summary | `docs/AI_USAGE.md` |
| Pricing (pure functions) | `apps/api/src/orders/pricing.ts` |
| Order creation and reservation | `apps/api/src/orders/orders.service.ts` |
| Every status transition | `apps/api/src/orders/order-lifecycle.service.ts` |
| Worker: expiry, sweeper, outbox relay, email, refunds | `apps/api/src/worker/` |
| Web app | `apps/web/src/` |

The API (`apps/api/src/main.ts`) and the worker (`apps/api/src/worker.ts`) are two entry points of one NestJS codebase and are deployed separately.

## Commands

Run from the repo root. Node.js 22+ and Docker are required.

```bash
npm install                            # also generates the Prisma client
cp apps/api/.env.example apps/api/.env
npm run setup                          # Docker services + migrations + seed
npm run dev                            # API :3000, worker, web :5173
npm test                               # unit + integration; needs the Docker services running
npm run test:e2e                       # Playwright, own DB/ports; safe alongside npm run dev
npm run outbox:retry -w apps/api -- --all-failed   # re-queue failed emails/refunds
```

Local services are bound to 127.0.0.1: Postgres :5433, Redis :6380, Mailpit SMTP :1025 and web UI :8025.

## Engineering rules

- Money is stored as integer minor units, never floats. Rates and discounts are basis points.
- VAT is rounded per line, half-up, with integer arithmetic.
- Price, VAT rate and discount are snapshotted on the order.
- Status transitions are conditional updates (`UPDATE ... WHERE status = <expected>`), which makes them idempotent and safe with multiple instances and concurrent requests. The first committed transition wins, e.g. payment vs. expiry. Time checks use the database clock (`now()`).
- All transitions go through `OrderLifecycle`. Do not update `orders.status` anywhere else.
- Stock and coupon reservation happen in the order-creation transaction, using conditional updates in product-id order. The same order is used when releasing, which prevents deadlocks.
- Expiry has two mechanisms: a BullMQ delayed job, scheduled when the order is created; a periodic sweeper that catches anything the delayed job missed. Both call the same idempotent transition.
- Email uses the transactional outbox pattern. The outbox row, not the BullMQ job, is the source of truth. Email failures must never change the order.
- Refunds are asynchronous: `paid` → `refund_pending` → `refunded`, completed by the worker.
- `POST /orders`, `/payments` and `/refund` accept an `Idempotency-Key` header.
- Validate all external input with zod. Raw SQL only through tagged templates (`$queryRaw`), never string concatenation.

## Conventions

- Code, comments, commits and docs are in English. The docs are submitted to Fena and should stay short and plain.
- A change to business rules updates `docs/DECISIONS.md`. A change to the API or schema updates `docs/DESIGN.md`.
- Every fix or new rule gets a test. Integration tests run against real Postgres, because the risky parts are concurrency and failure handling. Call worker logic directly with `fakeJob()` from `apps/api/test/helpers.ts` instead of waiting for BullMQ.

## Gotchas

- Prisma 7: the client is generated into `apps/api/src/generated/prisma` (gitignored, CJS, `importFileExtension = "js"`) and uses `@prisma/adapter-pg`. Run `npm run db:generate -w apps/api` after schema changes.
- CHECK constraints are not in `schema.prisma`. They live in the hand-written migration `*_check_constraints`. Add new invariants the same way, in a new migration.
- Never edit an applied migration. Create a new one. `prisma migrate reset` wipes data; don't use it on the demo database.
- Integration tests use the `fena_orders_test` database and Redis DB 1, E2E uses `fena_orders_e2e`, Redis DB 2 and ports 3200/5273. The API is built to `dist-e2e` for E2E so it doesn't clash with `nest --watch`.
- Rate limits are raised in test env; `test/rate-limit.spec.ts` lowers them by setting env before importing the app.
- `test/global-setup.ts` and `e2e/prepare-db.mjs` refuse to reset a database whose name doesn't end in `_test` / `_e2e`.
- The original brief PDF is not part of the repo and must not be committed.
