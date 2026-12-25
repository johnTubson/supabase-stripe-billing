# Supabase Stripe Billing

Team billing on Supabase and Stripe. The goal: a team's access always ends up matching Stripe, even when webhooks are late, repeated, out of order or lost.

**Status: in development.** The database is done: teams, roles, plan limits, access rules and the sync queue, with tests. The Stripe webhook, checkout and app screens aren't built yet.

## How it stays correct

- **A Stripe event is only a signal.** The sync worker will fetch the customer's current state from Stripe and save that, so late or repeated events can't bring back old data.
- **One job per customer.** A worker holds a lease with a token. If it stalls and another worker takes over, the old token can't write.
- **Access is worked out when it's read.** A failed payment keeps Pro for 7 days, then drops to Free on time without a scheduled job.
- **The database keeps teams apart.** Row level security covers every table, and signed-in users can only write through a few checked functions.

The rules live in [supabase/migrations](supabase/migrations).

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

This runs formatting, lint, types, unit tests, database tests, integration tests and a production build. It needs the local Supabase stack running.

```bash
pnpm test:mutation
```

This checks the database tests themselves. It breaks one rule at a time in a throwaway copy of the database, such as dropping a policy or skipping a role check, and expects the tests to fail. It takes a few minutes.

## License

MIT
