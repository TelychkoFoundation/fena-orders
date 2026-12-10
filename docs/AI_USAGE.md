# How I used AI

I built this with Claude Code (Claude Opus) as a pair programmer in the terminal. It wrote most of the code and drafts of the docs. I set the direction, made the product and architecture calls, reviewed the results at checkpoints, and decided what to keep. The excerpts below are translated.

## How the work was organised

I kept a `CLAUDE.md` file in the repo that the agent reads at the start of every session. It holds the agreed stack, the engineering rules and a progress checklist. That file did most of the steering: instead of repeating constraints in every prompt, I wrote them down once. An excerpt:

> - Money is stored as integer minor units, never floats.
> - Status transitions are conditional updates (`UPDATE ... WHERE status = <expected>`), which makes them idempotent and safe with multiple instances and concurrent requests. The first committed transition wins, e.g. payment vs. expiry.
> - Expiry has two mechanisms: a BullMQ delayed job, scheduled when the order is created; a periodic sweeper that catches anything the delayed job missed.
> - Email uses the transactional outbox pattern.

After that, the work went in stages: requirements → data model and API contract → scaffold → order creation → payments, expiry, email and refunds → frontend → tests → docs. Each stage ended with a summary from the agent and a decision from me about whether to continue.

## Requirements and planning

I went through the brief with the AI to list what was missing or ambiguous: VAT rounding, whether coupons are single-use, when stock is reserved, what counts as an abandoned order, the refund window. I sent clarifying questions to Fena. The answer was to act as the Product Manager, so I made those calls. They're recorded with reasons in [DECISIONS.md](DECISIONS.md).

Before any code, I asked for the data model and API contract as a document ([DESIGN.md](DESIGN.md)). The agent finished with two open questions instead of guessing:

> Two things I haven't confirmed with you: Prisma as the ORM (it's still marked "to be confirmed" in CLAUDE.md), and Mailpit in docker-compose as a local SMTP server with a web inbox, so the demo shows real emails. Shall we go with both and move on to the scaffold?

I agreed to both.

## Implementation

The agent wrote the code stage by stage. It typechecked each stage, then ran it against the real services with curl before calling it done. For the checkout it fired 10 parallel orders at a product with 3 in stock, and 5 parallel orders at one coupon, and checked the database afterwards.

Where library versions were newer than what the model knew (Prisma 7, BullMQ 6, NestJS 12), it read the installed packages' type definitions and bundled docs instead of relying on memory.

## Review and catching problems

These were the useful moments, where something was caught and fixed:

- **A destructive command was blocked, and the agent found a safer way.** After adding CHECK constraints to an already-applied migration, the agent tried `prisma migrate reset`. Prisma detected an AI agent and refused without my explicit consent. Instead of asking me to wipe the database, the agent reverted the edited migration and moved the constraints into a new one, so no data was lost.
- **Smoke runs caught runtime bugs that typechecking didn't.** The generated Prisma client imported `.ts` files, which crashed the compiled build. Fixed with a generator setting. An email with a leading space was rejected before trimming. Fixed in the shared email schema.
- **The UI was checked in a real browser.** The agent drove Chrome at desktop and mobile widths and read the screenshots. That surfaced a UX bug: an invalid coupon hid the whole price breakdown. Now the coupon is dropped with a message and the breakdown stays. It also led to a sticky basket bar on mobile, because the basket sat below a long catalogue.
- **The tests were tested.** Every new test passed on the first run, which on its own proves little. So the agent broke four core rules one at a time and confirmed each made a specific test fail: payment ignoring the deadline, an unconditional coupon reservation, an unconditional stock decrement, and the email sender re-sending finished events.
- **It reviewed its own test code.** Two assertions it had written worked but were convoluted, so it rewrote them before moving on.
- **A separate security review before publishing.** I had a second agent review the code without seeing the first agent's reasoning. It confirmed that all raw SQL is parameterized and no secrets are committed, and it found real but small issues. The Docker ports were open on all interfaces, so they now bind to localhost. The health check leaked connection errors. A malformed list cursor caused a 500. Customer-visible decline reasons were free text. Idempotency keys could get stuck after a crash. All of these are fixed and covered by regression tests. I then added rate limiting as a follow-up. Counters live in Redis so the limits hold across instances, and a test with two app instances proves it. `npm audit` flagged a ReDoS in a transitive dependency of the Prisma CLI. I pinned the patched version with an override instead of the suggested downgrade to Prisma 6.
- **The setup instructions were checked from a fresh copy** of the repo (install, migrate, seed, build, `npm run dev`). That exposed that `prisma generate` would fail on a fresh clone before `.env` exists, and the config was fixed.

## What I'd keep doing

Writing the rules down once (in `CLAUDE.md`) worked better than long prompts. Asking for verification against running services, not just "it compiles", caught real bugs. And stopping at stage boundaries kept the decisions with me while most of the typing went to the AI.
