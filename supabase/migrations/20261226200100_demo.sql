-- The public demo and its failure lab. The app only calls these when DEMO_MODE is on.

create table private.demo_labs (
  org_id uuid primary key references public.organizations (id) on delete cascade,
  -- A team the visitor is not in, for showing that its data stays hidden.
  rival_org_id uuid not null references public.organizations (id) on delete cascade,
  drop_webhooks_until timestamptz
);
create index demo_labs_rival_org_id_idx on private.demo_labs (rival_org_id);

create table private.lab_events (
  id bigint generated always as identity primary key,
  org_id uuid not null references public.organizations (id) on delete cascade,
  kind text not null,
  fields jsonb not null,
  occurred_at timestamptz not null
);
create index lab_events_org_id_occurred_at_idx
  on private.lab_events (org_id, occurred_at desc, id desc);

alter table private.demo_labs enable row level security;
alter table private.lab_events enable row level security;
grant select, insert, update, delete on private.demo_labs, private.lab_events to service_role;

-- Gives a visitor two teams of their own. Calling it again returns the first one.
create function public.start_demo(p_user uuid) returns uuid
language plpgsql set search_path = '' as $$
declare
  v_first uuid;
  v_second uuid;
  v_rival uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended('start_demo:' || p_user::text, 0));
  select o.id into v_first
  from public.memberships m
  join private.demo_labs l on l.org_id = m.org_id
  join public.organizations o on o.id = m.org_id
  where m.user_id = p_user
  order by o.name limit 1;
  if found then return v_first; end if;

  insert into public.organizations (name, is_demo) values ('Acme Studio', true) returning id into v_first;
  insert into public.organizations (name, is_demo) values ('Globex Labs', true) returning id into v_second;
  insert into public.organizations (name, is_demo) values ('Rival Inc', true) returning id into v_rival;
  insert into public.memberships (org_id, user_id, role)
  values (v_first, p_user, 'owner'), (v_second, p_user, 'owner');
  insert into public.projects (org_id, name)
  values (v_first, 'Website redesign'), (v_second, 'Mobile app'),
         (v_rival, 'Secret launch plan'), (v_rival, 'Acquisition targets');
  insert into private.demo_labs (org_id, rival_org_id) values (v_first, v_rival), (v_second, v_rival);
  return v_first;
end;
$$;

-- Null unless the user manages this demo team.
create function public.get_lab(p_org uuid, p_user uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'customerId', (
      select c.stripe_customer_id from public.billing_customers c where c.org_id = l.org_id),
    'droppingUntil', case when l.drop_webhooks_until > now() then l.drop_webhooks_until end,
    'rivalOrgId', l.rival_org_id,
    'rivalProjectCount', (
      select count(*) from public.projects p where p.org_id = l.rival_org_id),
    'subscriptions', (
      select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'status', s.status) order by s.id), '[]')
      from public.subscriptions s where s.org_id = l.org_id),
    'events', (
      select coalesce(jsonb_agg(to_jsonb(e) order by e.at desc, e.id desc), '[]') from (
        select x.id, x.kind, x.fields, x.occurred_at as at from private.lab_events x
        where x.org_id = l.org_id order by x.occurred_at desc, x.id desc limit 30) e),
    'repairs', (
      select coalesce(jsonb_agg(to_jsonb(r) order by r.at desc, r.id desc), '[]') from (
        select x.id, x.before_state as before, x.after_state as after, x.repaired_at as at
        from private.drift_log x
        where x.org_id = l.org_id order by x.repaired_at desc, x.id desc limit 5) r)
  )
  from private.demo_labs l
  join public.memberships m on m.org_id = l.org_id
  where l.org_id = p_org and m.user_id = p_user and m.role in ('owner', 'admin');
$$;

-- Expires by itself, so an abandoned lab goes back to normal.
create function public.set_webhook_drop(p_org uuid, p_dropping boolean) returns void
language sql set search_path = '' as $$
  update private.demo_labs l
  set drop_webhooks_until = case when p_dropping then now() + interval '10 minutes' end
  where l.org_id = p_org;
$$;

create function public.is_webhook_dropped(p_customer text) returns boolean
language sql stable set search_path = '' as $$
  select exists (
    select 1 from public.billing_customers c
    join private.demo_labs l on l.org_id = c.org_id
    where c.stripe_customer_id = p_customer and l.drop_webhooks_until > now()
  );
$$;

-- Lines about customers that are not in the demo are left out.
create function public.record_lab_events(p_events jsonb) returns void
language sql set search_path = '' as $$
  insert into private.lab_events (org_id, kind, fields, occurred_at)
  select l.org_id, e.line ->> 'kind', e.line -> 'fields', (e.line ->> 'at')::timestamptz
  from jsonb_array_elements(p_events) with ordinality as e (line, position)
  join public.billing_customers c on c.stripe_customer_id = e.line ->> 'customer'
  join private.demo_labs l on l.org_id = c.org_id
  order by e.position;
$$;

revoke execute on function
  public.start_demo(uuid), public.get_lab(uuid, uuid), public.set_webhook_drop(uuid, boolean),
  public.is_webhook_dropped(text), public.record_lab_events(jsonb)
from public, anon, authenticated;
grant execute on function
  public.start_demo(uuid), public.get_lab(uuid, uuid), public.set_webhook_drop(uuid, boolean),
  public.is_webhook_dropped(text), public.record_lab_events(jsonb)
to service_role;
