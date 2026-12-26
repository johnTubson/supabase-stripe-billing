-- Rule: a Stripe event is a signal to refetch a customer, never the data that gets written.

-- A reconcile waits before it runs. If the webhook was only slow it lands first and takes over the
-- job, so the difference is not logged as drift.
create function public.request_sync(
  p_customer text, p_reason text, p_delay_seconds integer default 0
) returns void
language sql set search_path = '' as $$
  insert into private.sync_queue as q (stripe_customer_id, reason, next_attempt_at)
  values (p_customer, p_reason, now() + make_interval(secs => p_delay_seconds))
  on conflict (stripe_customer_id) do update set
    requested_seq = q.requested_seq + 1,
    -- A pending webhook already explains the difference, so it must not be logged as drift.
    reason = case when q.requested_seq > q.done_seq and excluded.reason = 'reconcile'
                  then q.reason else excluded.reason end,
    attempts = 0,
    next_attempt_at = case when q.requested_seq > q.done_seq
                           then least(q.next_attempt_at, excluded.next_attempt_at)
                           else excluded.next_attempt_at end;
$$;

create function public.ingest_stripe_event(
  p_id text, p_type text, p_customer text default null
) returns text
language plpgsql set search_path = '' as $$
declare
  v_known boolean;
  v_rows integer;
begin
  v_known := exists (
    select 1 from public.billing_customers c where c.stripe_customer_id = p_customer
  );
  insert into private.stripe_events (id, type, stripe_customer_id, outcome)
  values (p_id, p_type, p_customer, case when v_known then 'queued' else 'ignored' end)
  on conflict (id) do nothing;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then return 'duplicate'; end if;
  if not v_known then return 'ignored'; end if;
  perform public.request_sync(p_customer, 'webhook');
  return 'queued';
end;
$$;

create function public.claim_sync_jobs(
  p_limit integer, p_lease_seconds integer default 60, p_customer text default null
) returns table (stripe_customer_id text, lease_token uuid)
language sql set search_path = '' as $$
  with due as materialized (
    select q.stripe_customer_id
    from private.sync_queue q
    where q.requested_seq > q.done_seq
      and q.next_attempt_at <= now()
      and (q.lease_expires_at is null or q.lease_expires_at < now())
      and q.attempts < 8
      and (p_customer is null or q.stripe_customer_id = p_customer)
    order by q.next_attempt_at
    limit p_limit
    for update skip locked
  )
  update private.sync_queue q set
    lease_token = gen_random_uuid(),
    leased_seq = q.requested_seq,
    lease_expires_at = now() + make_interval(secs => p_lease_seconds),
    attempts = q.attempts + 1
  from due where q.stripe_customer_id = due.stripe_customer_id
  returning q.stripe_customer_id, q.lease_token;
$$;

-- p_subscriptions must be the customer's complete list from Stripe (status = all, every page).
create function public.apply_customer_snapshot(
  p_customer text, p_lease_token uuid, p_subscriptions jsonb
) returns text
language plpgsql set search_path = '' as $$
declare
  v_job private.sync_queue%rowtype;
  v_org uuid;
  v_before jsonb;
  v_after jsonb;
begin
  -- The token is a fence: a worker that stalled past its lease holds an old token and cannot write.
  select * into v_job from private.sync_queue q
  where q.stripe_customer_id = p_customer and q.lease_token = p_lease_token
  for update;
  if not found then return 'lease_lost'; end if;

  select c.org_id into strict v_org from public.billing_customers c
  where c.stripe_customer_id = p_customer;

  select coalesce(jsonb_agg(to_jsonb(s) - 'synced_at' order by s.id), '[]') into v_before
  from public.subscriptions s where s.org_id = v_org;

  insert into public.subscriptions as s (
    id, org_id, status, price_id, cancel_at_period_end, current_period_end, past_due_since
  )
  select x.id, v_org, x.status, x.price_id, x.cancel_at_period_end,
         x.current_period_end, x.past_due_since
  from jsonb_to_recordset(p_subscriptions) as x (
    id text, status public.subscription_status, price_id text,
    cancel_at_period_end boolean, current_period_end timestamptz, past_due_since timestamptz
  )
  on conflict (id) do update set
    status = excluded.status, price_id = excluded.price_id,
    cancel_at_period_end = excluded.cancel_at_period_end,
    current_period_end = excluded.current_period_end,
    past_due_since = excluded.past_due_since, synced_at = now()
  where s.org_id = excluded.org_id;

  update public.subscriptions s set status = 'canceled', synced_at = now()
  where s.org_id = v_org and s.status <> 'canceled'
    and not exists (
      select 1 from jsonb_array_elements(p_subscriptions) e where e ->> 'id' = s.id
    );

  select coalesce(jsonb_agg(to_jsonb(s) - 'synced_at' order by s.id), '[]') into v_after
  from public.subscriptions s where s.org_id = v_org;

  if v_job.reason = 'reconcile' and v_before is distinct from v_after then
    insert into private.drift_log (org_id, before_state, after_state)
    values (v_org, v_before, v_after);
  end if;

  update public.billing_customers c set last_synced_at = now()
  where c.stripe_customer_id = p_customer;
  -- Events that arrived after the claim keep requested_seq ahead, so the job stays due.
  update private.sync_queue q set
    done_seq = v_job.leased_seq, lease_token = null, leased_seq = null,
    lease_expires_at = null, attempts = 0, last_error = null
  where q.stripe_customer_id = p_customer;
  return case when v_before is distinct from v_after then 'changed' else 'unchanged' end;
end;
$$;

-- Returns 'stopped' when claim_sync_jobs will not hand the job out again, so the worker can alert.
create function public.fail_sync_job(
  p_customer text, p_lease_token uuid, p_error_code text
) returns text
language sql set search_path = '' as $$
  with failed as (
    update private.sync_queue q set
      lease_token = null, leased_seq = null, lease_expires_at = null,
      last_error = left(p_error_code, 100),
      next_attempt_at = now()
        + make_interval(secs => least(3600, 5 * power(2, q.attempts)) * (0.5 + random() / 2))
    where q.stripe_customer_id = p_customer and q.lease_token = p_lease_token
    returning q.attempts
  )
  select coalesce(
    (select case when f.attempts >= 8 then 'stopped' else 'retrying' end from failed f),
    'lease_lost'
  );
$$;

revoke execute on function
  public.request_sync(text, text, integer),
  public.ingest_stripe_event(text, text, text),
  public.claim_sync_jobs(integer, integer, text),
  public.apply_customer_snapshot(text, uuid, jsonb),
  public.fail_sync_job(text, uuid, text)
from public, anon, authenticated;
grant execute on function
  public.request_sync(text, text, integer),
  public.ingest_stripe_event(text, text, text),
  public.claim_sync_jobs(integer, integer, text),
  public.apply_customer_snapshot(text, uuid, jsonb),
  public.fail_sync_job(text, uuid, text)
to service_role;
