-- What a public deployment needs: schedules, limits, cleanup and a health report.
create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron with schema pg_catalog;

create table private.job_runs (
  job text primary key check (job in ('reconcile', 'cleanup')),
  finished_at timestamptz not null default now()
);
create table private.rate_limits (
  org_id uuid not null references public.organizations (id) on delete cascade,
  action text not null check (action in ('billing', 'lab')),
  window_started_at timestamptz not null default now(),
  used integer not null default 1,
  primary key (org_id, action)
);
alter table private.job_runs enable row level security;
alter table private.rate_limits enable row level security;
grant select, insert, update, delete on private.job_runs, private.rate_limits to service_role;

-- Does nothing until Vault holds app_url and sync_secret, so a local database calls nobody.
-- pg_net stores the header for a moment, so the secret must be one that can only trigger a sync.
create function private.call_app(p_path text) returns bigint
language sql set search_path = '' as $$
  select net.http_post(
    url := url.decrypted_secret || p_path,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || secret.decrypted_secret),
    timeout_milliseconds := 10000)
  from vault.decrypted_secrets url
  join vault.decrypted_secrets secret on secret.name = 'sync_secret'
  where url.name = 'app_url';
$$;

-- Asks the database first, so an idle app is not woken every minute.
create function private.sweep_if_due() returns bigint
language sql set search_path = '' as $$
  select private.call_app('/api/internal/sync')
  where exists (
    select 1 from private.sync_queue q
    where q.requested_seq > q.done_seq and q.next_attempt_at <= now() and q.attempts < 8
  );
$$;

create function private.purge_history() returns void
language plpgsql set search_path = '' as $$
begin
  -- Stripe stops retrying an event after 3 days, so its id is not needed for longer.
  delete from private.stripe_events e where e.received_at < now() - interval '30 days';
  delete from cron.job_run_details d where d.end_time < now() - interval '7 days';
end;
$$;

revoke execute on function
  private.call_app(text), private.sweep_if_due(), private.purge_history()
from public;

select cron.schedule('sweep', '* * * * *', 'select private.sweep_if_due()');
select cron.schedule('reconcile', '7 * * * *', $$select private.call_app('/api/internal/reconcile')$$);
select cron.schedule('purge-history', '23 3 * * *', 'select private.purge_history()');

-- One counter per team and action. Check that the caller may act for the team first.
create function public.use_rate_limit(
  p_org uuid, p_action text, p_limit integer, p_window_seconds integer
) returns boolean
language sql set search_path = '' as $$
  insert into private.rate_limits as r (org_id, action) values (p_org, p_action)
  on conflict (org_id, action) do update set
    used = case when r.window_started_at <= now() - make_interval(secs => p_window_seconds)
                then 1 else r.used + 1 end,
    window_started_at = case when r.window_started_at <= now() - make_interval(secs => p_window_seconds)
                             then now() else r.window_started_at end
  returning r.used <= p_limit;
$$;

-- Holds no customer data, because /api/health shows it to anyone.
create function public.get_health() returns table (
  oldest_due_seconds integer, stopped_jobs integer,
  last_reconcile_at timestamptz, last_cleanup_at timestamptz
)
language sql stable set search_path = '' as $$
  select
    (select coalesce(extract(epoch from now() - min(q.next_attempt_at)), 0)::integer
     from private.sync_queue q
     where q.requested_seq > q.done_seq and q.next_attempt_at <= now() and q.attempts < 8),
    (select count(*)::integer from private.sync_queue q
     where q.requested_seq > q.done_seq and q.attempts >= 8
       and (q.lease_expires_at is null or q.lease_expires_at < now())),
    (select j.finished_at from private.job_runs j where j.job = 'reconcile'),
    (select j.finished_at from private.job_runs j where j.job = 'cleanup');
$$;

create function public.list_expired_demo_teams(p_limit integer)
returns table (org_id uuid, stripe_customer_id text)
language sql stable set search_path = '' as $$
  select o.id, c.stripe_customer_id
  from public.organizations o
  left join public.billing_customers c on c.org_id = o.id
  where o.is_demo and o.created_at < now() - interval '24 hours'
  order by o.created_at
  limit p_limit;
$$;

create function public.delete_expired_demo_teams(p_orgs uuid[]) returns void
language sql set search_path = '' as $$
  delete from public.organizations o
  where o.id = any(p_orgs) and o.is_demo and o.created_at < now() - interval '24 hours';
$$;

-- SECURITY DEFINER because service_role cannot delete from auth.users.
create function public.finish_demo_cleanup() returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_deleted integer;
begin
  delete from auth.users u
  where u.is_anonymous and u.created_at < now() - interval '24 hours'
    and not exists (select 1 from public.memberships m where m.user_id = u.id);
  get diagnostics v_deleted = row_count;
  insert into private.job_runs (job) values ('cleanup')
  on conflict (job) do update set finished_at = now();
  return v_deleted;
end;
$$;

revoke execute on function
  public.use_rate_limit(uuid, text, integer, integer),
  public.get_health(),
  public.list_expired_demo_teams(integer),
  public.delete_expired_demo_teams(uuid[]),
  public.finish_demo_cleanup()
from public, anon, authenticated;
grant execute on function
  public.use_rate_limit(uuid, text, integer, integer),
  public.get_health(),
  public.list_expired_demo_teams(integer),
  public.delete_expired_demo_teams(uuid[]),
  public.finish_demo_cleanup()
to service_role;

-- Same as before, plus a note of when the comparison ran.
create or replace function public.queue_differences(p_subscriptions jsonb, p_delay_seconds integer)
returns integer
language sql set search_path = '' as $$
  with remote as materialized (
    select x.*, c.org_id
    from jsonb_to_recordset(p_subscriptions) as x (
      id text, customer text, status public.subscription_status, price_id text,
      cancel_at_period_end boolean, current_period_end timestamptz, past_due_since timestamptz
    )
    join public.billing_customers c on c.stripe_customer_id = x.customer
  ), differing as (
    select r.customer
    from remote r
    left join public.subscriptions s on s.id = r.id and s.org_id = r.org_id
    where (r.status, r.price_id, r.cancel_at_period_end, r.current_period_end, r.past_due_since)
      is distinct from
      (s.status, s.price_id, s.cancel_at_period_end, s.current_period_end, s.past_due_since)
      or s.id is null
    union
    select c.stripe_customer_id
    from public.subscriptions s
    join public.billing_customers c on c.org_id = s.org_id
    where s.status <> 'canceled' and not exists (select 1 from remote r where r.id = s.id)
  ), queued as materialized (
    select public.request_sync(d.customer, 'reconcile', p_delay_seconds) from differing d
  ), noted as (
    insert into private.job_runs (job) values ('reconcile')
    on conflict (job) do update set finished_at = now()
  )
  select count(*)::integer from queued;
$$;

-- Same as before, plus a cap: anyone with a session can call this straight through the API.
create or replace function public.create_organization(p_name text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := (select auth.uid());
  v_org uuid;
begin
  if v_user is null then
    raise exception 'not_signed_in' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('create_organization:' || v_user::text, 0));
  if (select count(*) from public.memberships m where m.user_id = v_user and m.role = 'owner') >= 10 then
    raise exception 'team_limit_reached' using errcode = 'P0001';
  end if;
  insert into public.organizations (name, is_demo)
  values (p_name, coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false))
  returning id into v_org;
  insert into public.memberships (org_id, user_id, role) values (v_org, v_user, 'owner');
  return v_org;
end;
$$;
