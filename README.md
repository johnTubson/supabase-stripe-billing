# Supabase Stripe Billing

**Team billing that repairs itself: a team's access always ends up matching Stripe, even when webhooks are late, repeated, out of order or lost.**

**[Try the live demo](https://supabase-stripe-billing.vercel.app)**. It needs no signup and runs in Stripe test mode. Pay with card `4242 4242 4242 4242`, any future date and any CVC.

![A subscription is canceled in Stripe and the webhook is lost. The app still says active until the reconciler repairs it.](docs/images/demo.gif)

Recorded with `pnpm demo`, which uses a local stand-in for Stripe.

## Break it yourself

1. Start the demo and subscribe to Pro.
2. Open the Failure Lab and press **Drop Webhook & Cancel**. Stripe now says canceled, but the app still says active.
3. Press **Reconcile Now**. The app finds the difference, repairs it and logs both versions.

The lab can also send one webhook three times, stall a worker halfway through a sync, and try to read another team's projects. The timeline shows the app's own log lines. The app simulates the faults, not Stripe. They affect only your team, and dropped webhooks end after 10 minutes.

## Claims and evidence

| Claim                                  | Evidence                                                                                                                                                      |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Forged or altered webhooks are refused | [Signature tests](test/integration/webhook-sync.test.ts) with a missing, wrong and expired signature, and a body changed after signing                        |
| Repeated events do no extra work       | [Ten copies of one event at once](test/integration/webhook-sync.test.ts) cause one sync                                                                       |
| Late events can't bring back old state | [Every order of events, and a worker that stalls](test/integration/webhook-sync.test.ts)                                                                      |
| Lost webhooks are found and repaired   | [Each kind of event lost in turn](test/integration/reconcile.test.ts), and the live demo                                                                      |
| One team can't read another's data     | [Every role against every table](supabase/tests/database/020_isolation_matrix.test.sql), and again [through the real API](test/integration/isolation.test.ts) |
| Those isolation tests catch mistakes   | [A script](scripts/mutation-check.mjs) breaks over 300 rules and permissions, one at a time, and expects the tests to fail each time                          |
| A failed payment has a clear outcome   | [Access tests](supabase/tests/database/050_access.test.sql) up to one second before and after the 7 days end                                                  |
| It can be run in production            | [Health report](https://supabase-stripe-billing.vercel.app/api/health) and [runbook](docs/RUNBOOK.md)                                                         |

## How it works

```mermaid
flowchart LR
  Stripe -- signed event --> Webhook[Webhook route]
  Webhook -- event and job,<br/>one transaction --> Queue[(Queue:<br/>one row per customer)]
  Return[Page after checkout] --> Queue
  Reconciler[Hourly reconciler] -- customers that differ --> Queue
  Queue -- lease and token --> Worker[Sync worker]
  Worker -- fetch all subscriptions --> Stripe
  Worker -- save if the token<br/>is still valid --> DB[(Subscriptions)]
  DB -- row level security --> App[Team pages]
```

- **A Stripe event is only a signal.** The worker fetches the customer's current state from Stripe and saves that. [Why](docs/decisions/0001-refetch-instead-of-trusting-events.md)
- **One job per customer.** A worker holds a lease with a token. If it stalls and another takes over, the old token can't write. [Why](docs/decisions/0002-one-queue-row-per-customer.md)
- **The database keeps teams apart.** Row level security covers every table, and signed-in users change data through a few checked functions. [Why](docs/decisions/0003-isolation-in-the-database.md)
- **Stripe gets a quick answer.** The webhook saves the event and its job, then replies. If the save fails, Stripe gets an error and sends the event again.
- **Lost webhooks are found.** Every hour the reconciler lists all subscriptions in Stripe and compares them with the database in one query. It waits two minutes before a repair, so a webhook that was only slow isn't logged as lost.
- **Paying is never proved by a URL.** The page after checkout asks for a sync and waits for the database to say Pro.
- **Access is worked out when it's read.** A failed payment keeps Pro for 7 days, then drops to Free on time without a scheduled job.
- **Silence is noticed.** The health report turns to 503 when a sync is late or gave up, or when a scheduled job stops running.

The rules live in [supabase/migrations](supabase/migrations). The webhook, worker and reconciler are in [src/server/billing](src/server/billing), and the lab in [src/server/demo](src/server/demo). The lab's code loads only when `DEMO_MODE` is on.

Built with Next.js 16, TypeScript, Supabase (Auth, Postgres, `pg_cron`, Vault), Stripe, Zod, Vitest, pgTAP and Playwright. The demo runs on Vercel and Supabase.

## Speed

Measured on 27 December 2026 with a production build, the database and the Stripe stand-in all on one laptop (Intel i7-3840QM, 16 GB). This is the app's own share of the time. Real use adds the network, and Stripe's time to answer and to send the webhook.

| What                                | Samples | Median | 95th percentile |
| ----------------------------------- | ------- | ------ | --------------- |
| Webhook reply, one at a time        | 200     | 18 ms  | 29 ms           |
| Webhook reply, ten at once          | 200     | 131 ms | 226 ms          |
| From payment to Pro in the database | 50      | 33 ms  | 49 ms           |

## Run it

You need Node 22, pnpm 10 and Docker. The first start downloads several Docker images.

```bash
pnpm install
pnpm db:start
pnpm env:local
pnpm demo
```

Then open http://localhost:3000. `pnpm demo` runs a small stand-in for Stripe next to the app, so you need no Stripe account.

`pnpm env:local` writes `.env.local` with the local Supabase keys and fresh random secrets. The Stripe values are placeholders, which is enough for `pnpm demo`.

### With a real Stripe sandbox

1. Create a monthly price for a product called Pro, and save the customer portal settings once.
2. Create a restricted key: write access to Customers, Checkout Sessions, Customer portal and Subscriptions, read access to Invoices, nothing else.
3. Put the key and the secret from `stripe listen --print-secret` in `.env.local`, and set `DEMO_MODE=true` for the lab.
4. Tell the local database which price means Pro. Repeat this after `pnpm db:reset`.

```bash
pnpm supabase db query "insert into public.plans values ('price_...', 'pro')"
pnpm dev
pnpm stripe:listen # in a second terminal
```

If you ran `pnpm demo` before, open the app in a private window. Your old demo team has a customer that only the stand-in knows, so real Stripe refuses its checkout.

The server checks its config on startup and refuses to run with a live Stripe key.

## Test it

```bash
pnpm exec playwright install chromium
pnpm db:reset # the tests expect an empty database
pnpm check
```

This runs formatting, lint, types, unit tests, database tests, integration tests, a production build and browser tests. It needs the local Supabase stack running, but no Stripe account: the tests point the real Stripe SDK at an in-memory [fake](test/support/fake-stripe.ts) that can stall, fail or change its answer halfway through.

```bash
pnpm test:mutation
```

This checks the database tests themselves. It breaks one rule at a time in a throwaway copy of the database, such as dropping a policy or skipping a role check, and expects the tests to fail. It takes a few minutes.

## Limits

- It is a demo in Stripe test mode and has never handled real customers. The server refuses to start with a live key.
- There is no tax, refund, dispute or multi-currency handling, and one paid plan.
- A subscription must have exactly one item. The app reports others as errors instead of guessing.
- A webhook that is lost completely can take a little over an hour to be repaired.
- The reconciler has 40 seconds to read the whole Stripe account. A large account needs a longer limit.
- The hosted database has no backup routine, because it holds only demo data. Demo teams are deleted after about a day.

## License

MIT
