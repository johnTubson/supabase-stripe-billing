-- Reference design for the billing sync core. Split into Supabase migrations when building.
-- Rule: a Stripe event is a signal to refetch a customer, never the data that gets written.

create schema if not exists private;
create schema if not exists authz;
revoke all on schema private, authz from public;
grant usage on schema private to service_role;
grant usage on schema authz to authenticated, service_role;

create type public.org_role as enum ('owner', 'admin', 'member');
create type public.subscription_status as enum (
  'incomplete', 'incomplete_expired', 'trialing', 'active',
  'past_due', 'canceled', 'unpaid', 'paused'
);

create table public.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 1 and 80),
  is_demo boolean not null default false,
  created_at timestamptz not null default now()
);
create index organizations_demo_created_at_idx on public.organizations (created_at) where is_demo;

create table public.memberships (
  org_id uuid not null references public.organizations (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role public.org_role not null,
  primary key (org_id, user_id)
);
create index memberships_user_id_org_id_idx on public.memberships (user_id, org_id);

create table public.billing_customers (
  org_id uuid primary key references public.organizations (id) on delete cascade,
  stripe_customer_id text not null unique,
  last_synced_at timestamptz
);

create table public.subscriptions (
  id text primary key,
  org_id uuid not null references public.organizations (id) on delete cascade,
  status public.subscription_status not null,
  price_id text not null,
  cancel_at_period_end boolean not null,
  current_period_end timestamptz,
  past_due_since timestamptz,
  synced_at timestamptz not null default now()
);
create index subscriptions_org_id_idx on public.subscriptions (org_id);

create table private.stripe_events (
  id text primary key,
  type text not null,
  stripe_customer_id text,
  outcome text not null check (outcome in ('queued', 'ignored')),
  received_at timestamptz not null default now()
);
create index stripe_events_received_at_idx on private.stripe_events (received_at);

create table private.sync_queue (
  stripe_customer_id text primary key
    references public.billing_customers (stripe_customer_id) on delete cascade,
  reason text not null check (reason in ('webhook', 'checkout_return', 'reconcile')),
  requested_seq bigint not null default 1,
  done_seq bigint not null default 0,
  leased_seq bigint,
  lease_token uuid,
  lease_expires_at timestamptz,
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  last_error text
);
create index sync_queue_due_idx on private.sync_queue (next_attempt_at)
  where requested_seq > done_seq;

create table private.drift_log (
  id bigint generated always as identity primary key,
  org_id uuid not null references public.organizations (id) on delete cascade,
  before_state jsonb not null,
  after_state jsonb not null,
  repaired_at timestamptz not null default now()
);
create index drift_log_org_id_repaired_at_idx on private.drift_log (org_id, repaired_at desc);

-- SECURITY DEFINER so policies on memberships do not recurse into themselves.
create function authz.my_org_ids() returns setof uuid
language sql stable security definer set search_path = '' as $$
  select m.org_id from public.memberships m where m.user_id = (select auth.uid());
$$;
revoke execute on function authz.my_org_ids() from public;
grant execute on function authz.my_org_ids() to authenticated;

alter table public.organizations enable row level security;
alter table public.memberships enable row level security;
alter table public.billing_customers enable row level security;
alter table public.subscriptions enable row level security;
alter table private.stripe_events enable row level security;
alter table private.sync_queue enable row level security;
alter table private.drift_log enable row level security;

revoke all on public.organizations, public.memberships, public.billing_customers,
  public.subscriptions from public, anon, authenticated;
grant select on public.organizations, public.memberships, public.subscriptions to authenticated;
grant select, insert, update, delete on public.organizations, public.memberships,
  public.billing_customers, public.subscriptions to service_role;
grant select, insert, update, delete on private.stripe_events, private.sync_queue,
  private.drift_log to service_role;

create policy organizations_select_member on public.organizations
  for select to authenticated using (id in (select authz.my_org_ids()));
create policy memberships_select_member on public.memberships
  for select to authenticated using (org_id in (select authz.my_org_ids()));
create policy subscriptions_select_member on public.subscriptions
  for select to authenticated using (org_id in (select authz.my_org_ids()));

create function public.request_sync(p_customer text, p_reason text) returns void
language sql set search_path = '' as $$
  insert into private.sync_queue as q (stripe_customer_id, reason)
  values (p_customer, p_reason)
  on conflict (stripe_customer_id) do update set
    requested_seq = q.requested_seq + 1,
    -- A pending webhook already explains the difference, so it must not be logged as drift.
    reason = case when q.requested_seq > q.done_seq and excluded.reason = 'reconcile'
                  then q.reason else excluded.reason end,
    attempts = 0,
    next_attempt_at = now();
$$;

create function public.ingest_stripe_event(p_id text, p_type text, p_customer text) returns text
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

create function public.fail_sync_job(
  p_customer text, p_lease_token uuid, p_error_code text
) returns void
language sql set search_path = '' as $$
  update private.sync_queue q set
    lease_token = null, leased_seq = null, lease_expires_at = null,
    last_error = left(p_error_code, 100),
    next_attempt_at = now()
      + make_interval(secs => least(3600, 5 * power(2, q.attempts)) * (0.5 + random() / 2))
  where q.stripe_customer_id = p_customer and q.lease_token = p_lease_token;
$$;

create function authz.access_level(
  p_status public.subscription_status, p_past_due_since timestamptz, p_now timestamptz
) returns text
language sql immutable set search_path = '' as $$
  select case p_status
    when 'active' then 'full'
    when 'trialing' then 'full'
    when 'past_due' then
      case when p_past_due_since > p_now - interval '7 days' then 'grace' else 'none' end
    else 'none'
  end;
$$;

revoke execute on function
  public.request_sync(text, text),
  public.ingest_stripe_event(text, text, text),
  public.claim_sync_jobs(integer, integer, text),
  public.apply_customer_snapshot(text, uuid, jsonb),
  public.fail_sync_job(text, uuid, text)
from public, anon, authenticated;
grant execute on function
  public.request_sync(text, text),
  public.ingest_stripe_event(text, text, text),
  public.claim_sync_jobs(integer, integer, text),
  public.apply_customer_snapshot(text, uuid, jsonb),
  public.fail_sync_job(text, uuid, text)
to service_role;
