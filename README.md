# Supabase Stripe Billing

Team billing on Supabase and Stripe. The goal: a team's access always ends up matching Stripe, even when webhooks are late, repeated, out of order or lost.

**Status: in development.** The billing backend, the app screens and the failure lab work and are tested. The whole journey has also run against a real Stripe sandbox. Nothing is deployed yet.

## The failure lab

`pnpm demo` opens an app where you can break billing and watch it recover. No signup and no Stripe account: a small stand-in for Stripe runs next to the app. You get two sample teams of your own.

- **Lose a webhook.** The subscription is canceled in Stripe, but the app still says Pro. Run the reconciler and it finds the difference, repairs it and logs both versions.
- **Send one webhook three times.** One sync runs and two duplicates are ignored.
- **Stall a worker.** A second worker takes over, and the late write from the first is rejected.
- **Read another team's projects.** The query runs as you, and row level security returns nothing.

The timeline shows the app's own log lines. The app simulates the faults, not Stripe. They affect only your team and end after 10 minutes. The lab code loads only when `DEMO_MODE` is on.

## How it stays correct

- **A Stripe event is only a signal.** The sync worker fetches the customer's current state from Stripe and saves that, so late or repeated events can't bring back old data.
- **Stripe gets a quick answer.** The webhook checks the signature, saves the event and its job in one transaction, and replies. The sync runs after that. If the save fails, Stripe gets an error and sends the event again.
- **One job per customer.** A worker holds a lease with a token. If it stalls and another worker takes over, the old token can't write. Failed syncs back off, and stop with an error in the log after 8 attempts.
- **Lost webhooks are found.** A reconciler lists every subscription in Stripe, compares it with the database in one query, and queues only the customers that differ. It waits two minutes before repairing, so a webhook that was only slow isn't logged as lost.
- **Paying is never proved by a URL.** The page after checkout asks for a sync and waits for the database to say Pro. A team that already has a subscription in Stripe can't start a second checkout.
- **Access is worked out when it's read.** A failed payment keeps Pro for 7 days, then drops to Free on time without a scheduled job.
- **Silence is noticed.** `/api/health` turns to 503 when a sync is late or gave up, or when a scheduled job stops running.
- **The database keeps teams apart.** Row level security covers every table, and signed-in users can only write through a few checked functions.

The rules live in [supabase/migrations](supabase/migrations). The webhook and worker are in [src/server/billing](src/server/billing), and the lab in [src/server/demo](src/server/demo).

## In production

`pg_cron` asks the app to run due syncs every minute and to reconcile every hour. Its address and secret live in Supabase Vault. Without them it calls nobody, so a local database stays quiet.

A public demo also gets visitors who mean harm. Guest sign-in needs a Cloudflare Turnstile check, which Supabase verifies, so calling Supabase directly doesn't get around it. Checkout and the lab have limits per team. Demo teams, their visitors and their Stripe customers are deleted after about a day.

[docs/RUNBOOK.md](docs/RUNBOOK.md) says what to do when something breaks.

## Stack

Next.js 16, TypeScript, Supabase (Auth and Postgres), Stripe test mode, Zod, Vitest, pgTAP, Playwright.

## Run it

You need Node 22, pnpm 10 and Docker. The first start downloads several Docker images.

```bash
pnpm install
pnpm db:start
pnpm env:local
pnpm demo
```

Then open http://localhost:3000.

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
pnpm check
```

This runs formatting, lint, types, unit tests, database tests, integration tests, a production build and browser tests. It needs the local Supabase stack running, but no Stripe account: the tests point the real Stripe SDK at an in-memory [fake](test/support/fake-stripe.ts) that can stall, fail or change its answer halfway through.

```bash
pnpm test:mutation
```

This checks the database tests themselves. It breaks one rule at a time in a throwaway copy of the database, such as dropping a policy or skipping a role check, and expects the tests to fail. It takes a few minutes.

## License

MIT
