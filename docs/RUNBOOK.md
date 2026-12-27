# Runbook

What to do when the deployed app misbehaves. The app runs on Vercel, the database and sign-in on Supabase, and payments in a Stripe sandbox.

Start with the health report. It needs no login and holds no customer data.

```bash
curl -s https://supabase-stripe-billing.vercel.app/api/health
```

It answers 200 when all is well and 503 when something needs attention.

| Answer              | Meaning                                     | Go to                                           |
| ------------------- | ------------------------------------------- | ----------------------------------------------- |
| `down`              | The app cannot reach the database           | [Database unreachable](#database-unreachable)   |
| `sync_late`         | A sync has waited more than 10 minutes      | [Schedules not running](#schedules-not-running) |
| `sync_stopped`      | A sync failed 8 times and gave up           | [Stopped sync](#stopped-sync)                   |
| `reconcile_overdue` | No reconcile finished in the last 2 hours   | [Schedules not running](#schedules-not-running) |
| `cleanup_overdue`   | No demo cleanup finished in the last 2 days | [Cleanup failing](#cleanup-failing)             |

No answer at all means Vercel or the deployment itself is the problem. See [Roll back](#roll-back).

The SQL below goes in the Supabase SQL editor. Log lines are in Vercel under Logs, and each is one JSON object with an `event` name.

## Schedules

| Job                | When                               | Runs from                                  |
| ------------------ | ---------------------------------- | ------------------------------------------ |
| Sweep of due syncs | Every minute, only if one is due   | `pg_cron`, calls `/api/internal/sync`      |
| Reconcile          | 7 minutes past each hour           | `pg_cron`, calls `/api/internal/reconcile` |
| Clear old history  | Daily, 03:23 UTC                   | `pg_cron`, in the database                 |
| Demo cleanup       | Daily, between 04:00 and 05:00 UTC | Vercel, calls `/api/internal/cleanup`      |

## Stopped sync

Find the customer and the reason:

```sql
select stripe_customer_id, attempts, last_error
from private.sync_queue
where requested_seq > done_seq and attempts >= 8;
```

| `last_error`                                                      | Usual cause                                                                                    |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `stripe_request_rejected`                                         | The Stripe key is wrong, expired or missing a permission                                       |
| `stripe_unexpected_response`                                      | A subscription has more than one item, or Stripe changed a field. The log line names the field |
| `past_due_without_open_invoice`                                   | The unpaid invoice was voided, but Stripe still says past due                                  |
| `stripe_unreachable`, `stripe_unavailable`, `stripe_rate_limited` | A Stripe outage or too many requests                                                           |

Fix the cause, then start the job again. This is safe to repeat.

```sql
select public.request_sync('cus_...', 'reconcile');
```

It runs within a minute.

## Stripe outage

Do nothing at first. Teams keep the access they had, failed syncs retry with growing pauses, and Stripe sends its webhooks again later. New checkouts fail with a message.

When Stripe is back, the next hourly reconcile finds anything that was missed and restarts stopped jobs whose data differs. To avoid waiting an hour:

```sql
select private.call_app('/api/internal/reconcile');
```

## Schedules not running

1. Check that the jobs ran and succeeded:

   ```sql
   select j.jobname, d.status, d.return_message, d.start_time
   from cron.job_run_details d join cron.job j using (jobid)
   order by d.start_time desc limit 10;
   ```

2. Check what the app answered. 202 is right. 401 means the secret in Vault differs from `SYNC_SECRET` in Vercel.

   ```sql
   select status_code, error_msg, created from net._http_response order by created desc limit 10;
   ```

3. If there are no answers, check that Vault holds both names. Without them the jobs quietly do nothing.

   ```sql
   select name, updated_at from vault.secrets where name in ('app_url', 'sync_secret');
   ```

4. If the app answers 202 but the report stays the same, look for `reconcile_failed` or `sync_claim_failed` in the Vercel logs.

## Cleanup failing

Look for `cleanup_incomplete`, `cleanup_customer_failed` or `cleanup_failed` in the Vercel logs. A team stays until Stripe has deleted its customer, so the usual cause is the Stripe key. The next run picks up everything that was left. To run it now, use the Run button on Vercel's Cron Jobs page.

## Database unreachable

Free Supabase projects pause after a week without activity. Open the project in the Supabase dashboard and restore it if it is paused. Otherwise check Supabase's status page.

While the database is down, webhooks get a 500 and Stripe sends them again later. The reconciler finds the rest.

## Roll back

In Vercel, open Deployments and use Instant Rollback on the last good one. On the Hobby plan only the previous deployment is available.

Migrations are not rolled back. Write each one so that the previous version of the app still works with it, and undo a bad one with a new migration.

## Rotate a secret

| Secret                  | Steps                                                                                                                                 |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `SYNC_SECRET`           | Change it in Vercel and redeploy, then update Vault with the statement below. Scheduled calls get a 401 in between, which is harmless |
| `CRON_SECRET`           | Change it in Vercel and redeploy                                                                                                      |
| `STRIPE_SECRET_KEY`     | Roll the key in Stripe with an overlap, change it in Vercel, redeploy, then expire the old one                                        |
| `STRIPE_WEBHOOK_SECRET` | Roll the secret on the Stripe endpoint with an overlap, change it in Vercel and redeploy                                              |
| `SUPABASE_SECRET_KEY`   | Create a second key in Supabase, change it in Vercel, redeploy, then delete the old one                                               |
| Turnstile secret        | Rotate it in Cloudflare, then paste the new one into Supabase's bot protection settings                                               |

```sql
select vault.update_secret((select id from vault.secrets where name = 'sync_secret'), 'NEW VALUE');
```

If a secret leaked, skip the overlap and revoke the old one first.

## Restore the data

The Supabase free plan has no backups, and this deployment holds demo data only, so there is nothing worth restoring. To start again with an empty database:

1. Create a new Supabase project and run `supabase db push --remote` against it.
2. Add the row in `public.plans` and the two Vault secrets.
3. Turn on guest sign-in and bot protection in Supabase.
4. Change the three Supabase values in Vercel and redeploy.

With real customers this would not be good enough. Use a paid plan with point-in-time recovery. After restoring, run a reconcile: Stripe still knows every subscription, so billing repairs itself. Teams and projects come only from the backup.

## Practised

| Drill           | Date    | Result |
| --------------- | ------- | ------ |
| Stopped sync    | Not yet |        |
| Stripe outage   | Not yet |        |
| Secret rotation | Not yet |        |
| Rollback        | Not yet |        |
| New database    | Not yet |        |
