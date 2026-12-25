# Supabase Stripe Billing

Team billing on Supabase and Stripe. The goal: a team's access always ends up matching Stripe, even when webhooks are late, repeated, out of order or lost.

**Status: in development.** The project setup, config checks and CI are in place. The billing features aren't built yet. The database design they'll follow is in [docs/design/sync-core.sql](docs/design/sync-core.sql).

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

## License

MIT
