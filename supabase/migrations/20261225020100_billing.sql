create type public.subscription_status as enum (
  'incomplete', 'incomplete_expired', 'trialing', 'active',
  'past_due', 'canceled', 'unpaid', 'paused'
);

create table public.plan_features (
  plan text primary key,
  rank smallint not null unique,
  max_projects integer not null check (max_projects > 0)
);
insert into public.plan_features (plan, rank, max_projects) values ('free', 0, 3), ('pro', 1, 100);

-- Price ids differ per Stripe account, so rows come from seed.sql or the deploy, not a migration.
create table public.plans (
  stripe_price_id text primary key,
  plan text not null references public.plan_features (plan)
);
create index plans_plan_idx on public.plans (plan);

create table public.billing_customers (
  org_id uuid primary key references public.organizations (id) on delete cascade,
  stripe_customer_id text not null unique,
  last_synced_at timestamptz
);

create table public.subscriptions (
  id text primary key,
  org_id uuid not null references public.organizations (id) on delete cascade,
  status public.subscription_status not null,
  -- No foreign key to plans: an unknown price must still sync, and then grants nothing.
  price_id text not null,
  cancel_at_period_end boolean not null,
  current_period_end timestamptz,
  past_due_since timestamptz,
  synced_at timestamptz not null default now(),
  constraint subscriptions_past_due_has_start
    check (status <> 'past_due' or past_due_since is not null)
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

alter table public.plan_features enable row level security;
alter table public.plans enable row level security;
alter table public.billing_customers enable row level security;
alter table public.subscriptions enable row level security;
alter table private.stripe_events enable row level security;
alter table private.sync_queue enable row level security;
alter table private.drift_log enable row level security;

grant select on public.plan_features, public.plans, public.subscriptions to authenticated;
grant select, insert, update, delete on public.plan_features, public.plans,
  public.billing_customers, public.subscriptions to service_role;
grant select, insert, update, delete on private.stripe_events, private.sync_queue,
  private.drift_log to service_role;

create policy plan_features_select_signed_in on public.plan_features
  for select to authenticated using (true);
create policy plans_select_signed_in on public.plans
  for select to authenticated using (true);
create policy subscriptions_select_member on public.subscriptions
  for select to authenticated using (org_id in (select authz.my_org_ids()));
