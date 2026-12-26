# Supabase Stripe Billing

Team billing on Supabase and Stripe. The goal: a team's access always ends up matching Stripe, even when webhooks are late, repeated, out of order or lost.

**Status: in development.** The billing backend is done, with tests: webhook, sync worker, checkout, customer portal, and the reconciler that finds lost events. It has run against a fake Stripe, not a real test account yet. Sign-in and the app screens aren't built, and nothing is deployed.

## How it stays correct

- **A Stripe event is only a signal.** The sync worker fetches the customer's current state from Stripe and saves that, so late or repeated events can't bring back old data.
- **Stripe gets a quick answer.** The webhook checks the signature, saves the event and its job in one transaction, and replies. The sync runs after that. If the save fails, Stripe gets an error and sends the event again.
- **One job per customer.** A worker holds a lease with a token. If it stalls and another worker takes over, the old token can't write. Failed syncs back off, and stop with an error in the log after 8 attempts.
- **Lost webhooks are found.** A reconciler lists every subscription in Stripe, compares it with the database in one query, and queues only the customers that differ. It waits two minutes before repairing, so a webhook that was only slow isn't logged as lost.
- **Paying is never proved by a URL.** The page after checkout asks for a sync and waits for the database to say Pro. A team that already has a subscription in Stripe can't start a second checkout.
- **Access is worked out when it's read.** A failed payment keeps Pro for 7 days, then drops to Free on time without a scheduled job.
- **The database keeps teams apart.** Row level security covers every table, and signed-in users can only write through a few checked functions.

The rules live in [supabase/migrations](supabase/migrations). The webhook and worker are in [src/server/billing](src/server/billing).

## Stack

Next.js 16, TypeScript, Supabase (Auth and Postgres), Stripe test mode, Zod, Vitest, pgTAP.

## Run it

You need Node 22, pnpm 10 and Docker. The first start downloads several Docker images.

```bash
pnpm install
pnpm db:start
pnpm env:local
pnpm dev
```

`pnpm env:local` writes `.env.local` with the local Supabase keys and fresh random secrets. The Stripe values are placeholders.

The server checks its config on startup and refuses to run with a live Stripe key.

## Test it

```bash
pnpm check
```

This runs formatting, lint, types, unit tests, database tests, integration tests and a production build. It needs the local Supabase stack running, but no Stripe account: the tests point the real Stripe SDK at an in-memory [fake](test/support/fake-stripe.ts) that can stall, fail or change its answer halfway through.

```bash
pnpm test:mutation
```

This checks the database tests themselves. It breaks one rule at a time in a throwaway copy of the database, such as dropping a policy or skipping a role check, and expects the tests to fail. It takes a few minutes.

## License

MIT
