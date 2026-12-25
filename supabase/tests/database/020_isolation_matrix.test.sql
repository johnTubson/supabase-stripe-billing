-- Every role tries every operation on team A's rows in every public table.
begin;

create temp table actors (actor text primary key, user_id uuid);
insert into actors values
  ('owner', '00000000-0000-4000-8000-000000000001'),
  ('admin', '00000000-0000-4000-8000-000000000002'),
  ('member', '00000000-0000-4000-8000-000000000003'),
  ('outsider', '00000000-0000-4000-8000-000000000004'),
  ('visitor', null);
insert into auth.users (id) select user_id from actors where user_id is not null;

insert into public.organizations (id, name) values
  ('a0000000-0000-4000-8000-000000000000', 'A'), ('b0000000-0000-4000-8000-000000000000', 'B');
insert into public.memberships (org_id, user_id, role)
select 'a0000000-0000-4000-8000-000000000000', user_id, actor::public.org_role
from actors where actor in ('owner', 'admin', 'member');
insert into public.memberships
select 'b0000000-0000-4000-8000-000000000000', user_id, 'owner' from actors where actor = 'outsider';
insert into public.billing_customers (org_id, stripe_customer_id) values
  ('a0000000-0000-4000-8000-000000000000', 'cus_test_a'),
  ('b0000000-0000-4000-8000-000000000000', 'cus_test_b');
insert into public.subscriptions (id, org_id, status, price_id, cancel_at_period_end) values
  ('sub_test_a', 'a0000000-0000-4000-8000-000000000000', 'active', 'price_test', false),
  ('sub_test_b', 'b0000000-0000-4000-8000-000000000000', 'active', 'price_test', false);
insert into public.plans (stripe_price_id, plan) values ('price_test', 'pro');
insert into public.projects (org_id, name) values
  ('a0000000-0000-4000-8000-000000000000', 'A1'), ('b0000000-0000-4000-8000-000000000000', 'B1');

-- Returns the affected row count or 'denied', and always undoes the attempt.
create function pg_temp.try_as(p_user uuid, p_sql text) returns text language plpgsql as $$
declare
  v_rows bigint;
begin
  perform set_config('request.jwt.claims',
    case when p_user is null then '{"role":"anon"}'
         else json_build_object('sub', p_user, 'role', 'authenticated')::text end, true);
  perform set_config('role', case when p_user is null then 'anon' else 'authenticated' end, true);
  execute p_sql;
  get diagnostics v_rows = row_count;
  raise exception using errcode = 'ZZ999', message = v_rows::text;
exception
  when insufficient_privilege then return 'denied';
  when sqlstate 'ZZ999' then return sqlerrm;
end;
$$;

create temp table attempts (tbl text, op text, statement text);
insert into attempts
select t.tbl, 'read', format('select 1 from public.%I where %s', t.tbl, t.team_a)
from (values
  ('organizations', $$id = 'a0000000-0000-4000-8000-000000000000'$$),
  ('memberships', $$org_id = 'a0000000-0000-4000-8000-000000000000' and role = 'member'$$),
  ('billing_customers', $$org_id = 'a0000000-0000-4000-8000-000000000000'$$),
  ('subscriptions', $$org_id = 'a0000000-0000-4000-8000-000000000000'$$),
  ('projects', $$org_id = 'a0000000-0000-4000-8000-000000000000'$$),
  ('plans', $$stripe_price_id = 'price_test'$$),
  ('plan_features', $$plan = 'free'$$)
) as t (tbl, team_a);
insert into attempts
select tbl, 'delete', replace(statement, 'select 1 from', 'delete from') from attempts;
insert into attempts
select a.tbl, 'update', replace(
  replace(a.statement, 'select 1 from ', 'update '), ' where ', format(' set %s where ', s.change))
from attempts a join (values
  ('organizations', $$name = 'taken'$$), ('memberships', $$role = 'owner'$$),
  ('billing_customers', $$stripe_customer_id = 'cus_x'$$), ('subscriptions', $$status = 'active'$$),
  ('projects', $$name = 'renamed'$$), ('plans', $$plan = 'pro'$$),
  ('plan_features', $$max_projects = 1000$$)
) as s (tbl, change) on s.tbl = a.tbl and a.op = 'read';
insert into attempts values
  ('organizations', 'insert', $$insert into public.organizations (name) values ('x')$$),
  ('memberships', 'insert', $$insert into public.memberships (org_id, user_id, role)
    values ('a0000000-0000-4000-8000-000000000000', '00000000-0000-4000-8000-000000000004', 'owner')$$),
  ('billing_customers', 'insert', $$insert into public.billing_customers (org_id, stripe_customer_id)
    values ('a0000000-0000-4000-8000-000000000000', 'cus_x')$$),
  ('subscriptions', 'insert', $$insert into public.subscriptions
    (id, org_id, status, price_id, cancel_at_period_end)
    values ('sub_x', 'a0000000-0000-4000-8000-000000000000', 'active', 'price_test', false)$$),
  ('projects', 'insert', $$insert into public.projects (org_id, name)
    values ('a0000000-0000-4000-8000-000000000000', 'x')$$),
  ('plans', 'insert', $$insert into public.plans values ('price_x', 'pro')$$),
  ('plan_features', 'insert', $$insert into public.plan_features values ('x', 9, 9)$$);

-- Anything not listed here must be denied.
create temp table allowed (tbl text, op text, actor text, result text);
insert into allowed
select t, 'read', a.actor, case when a.actor = 'outsider' then '0' else '1' end
from unnest(array['organizations', 'memberships', 'subscriptions', 'projects']) t, actors a
where a.actor <> 'visitor';
insert into allowed
select t, 'read', a.actor, '1'
from unnest(array['plans', 'plan_features']) t, actors a where a.actor <> 'visitor';
insert into allowed values
  ('projects', 'update', 'owner', '1'), ('projects', 'update', 'admin', '1'),
  ('projects', 'update', 'member', '1'), ('projects', 'update', 'outsider', '0'),
  ('projects', 'delete', 'owner', '1'), ('projects', 'delete', 'admin', '1'),
  ('projects', 'delete', 'member', '0'), ('projects', 'delete', 'outsider', '0');

select plan(145);

select set_eq(
  'select distinct tbl from attempts',
  $$ select tablename::text from pg_tables where schemaname = 'public' $$,
  'the matrix covers every public table'
);

select is(
  pg_temp.try_as(a.user_id, t.statement),
  coalesce(w.result, 'denied'),
  format('%s %s %s', a.actor, t.op, t.tbl)
)
from attempts t
cross join actors a
left join allowed w on w.tbl = t.tbl and w.op = t.op and w.actor = a.actor
order by t.tbl, t.op, a.actor;

-- Without a WHERE clause the select policy does not apply, so each policy must hold on its own.
select is(
  pg_temp.try_as((select user_id from actors where actor = 'outsider'), t.statement),
  '1', format('without a filter, "%s" reaches only the caller''s own team', t.statement)
)
from (values
  ('select 1 from public.organizations'), ('select 1 from public.projects'),
  ($$update public.projects set name = 'renamed'$$), ('delete from public.projects')
) as t (statement);

select * from finish();
rollback;
