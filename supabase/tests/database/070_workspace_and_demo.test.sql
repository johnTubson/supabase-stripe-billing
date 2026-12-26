begin;
select plan(25);

insert into auth.users (id) values
  ('00000000-0000-4000-8000-000000000001'), ('00000000-0000-4000-8000-000000000002'),
  ('00000000-0000-4000-8000-000000000003');
insert into public.plans (stripe_price_id, plan) values ('price_test', 'pro');
create temp table ids (name text primary key, id uuid);
grant all on ids to service_role, authenticated;

set local role service_role;
insert into ids values ('acme', public.start_demo('00000000-0000-4000-8000-000000000001'));
insert into ids select 'globex', m.org_id from public.memberships m
  where m.user_id = '00000000-0000-4000-8000-000000000001' and m.org_id <> (select id from ids where name = 'acme');
insert into ids select 'rival', l.rival_org_id from private.demo_labs l
  where l.org_id = (select id from ids where name = 'acme');
insert into ids values ('other', public.start_demo('00000000-0000-4000-8000-000000000002'));
create function pg_temp.org(p_name text) returns uuid language sql as $$ select id from ids where name = p_name $$;
insert into public.memberships values (pg_temp.org('acme'), '00000000-0000-4000-8000-000000000003', 'member');

select is(public.start_demo('00000000-0000-4000-8000-000000000001'), pg_temp.org('acme'), 'starting twice returns the same team');
select is((select count(*) from public.memberships where user_id = '00000000-0000-4000-8000-000000000001'), 2::bigint, 'a visitor owns two teams');
select isnt(pg_temp.org('other'), pg_temp.org('acme'), 'each visitor gets their own teams');
select ok((select bool_and(is_demo) from public.organizations where id in (select id from ids)), 'every demo team is marked for cleanup');
select is((select count(*) from public.memberships where org_id = pg_temp.org('rival')), 0::bigint, 'nobody is in the rival team');

insert into public.billing_customers (org_id, stripe_customer_id) values
  (pg_temp.org('acme'), 'cus_acme'), (pg_temp.org('globex'), 'cus_globex');
insert into public.subscriptions
  (id, org_id, status, price_id, cancel_at_period_end, current_period_end, past_due_since) values
  ('sub_old', pg_temp.org('acme'), 'canceled', 'price_test', false, '2030-01-01T00:00:00Z', null),
  ('sub_unpaid', pg_temp.org('acme'), 'unpaid', 'price_test', false, '2029-01-01T00:00:00Z', null),
  ('sub_live', pg_temp.org('acme'), 'active', 'price_test', true, '2028-01-01T00:00:00Z', null);

select is(public.is_webhook_dropped('cus_acme'), false, 'webhooks arrive by default');
select public.set_webhook_drop(pg_temp.org('acme'), true) as ignore \gset
select is(public.is_webhook_dropped('cus_acme'), true, 'a lab can drop its webhooks');
select is(public.is_webhook_dropped('cus_globex'), false, 'other teams are not affected');
select is((select drop_webhooks_until from private.demo_labs where org_id = pg_temp.org('acme')),
  now() + interval '10 minutes', 'the fault ends after ten minutes');
select isnt(public.get_lab(pg_temp.org('acme'), '00000000-0000-4000-8000-000000000001') ->> 'droppingUntil', null, 'the lab shows the fault');
update private.demo_labs set drop_webhooks_until = now();
select is(public.is_webhook_dropped('cus_acme'), false, 'an expired fault does nothing');
select is(public.get_lab(pg_temp.org('acme'), '00000000-0000-4000-8000-000000000001') ->> 'droppingUntil', null, 'and is not shown');
select public.set_webhook_drop(pg_temp.org('acme'), true) as ignore \gset
select public.set_webhook_drop(pg_temp.org('acme'), false) as ignore \gset
select is(public.is_webhook_dropped('cus_acme'), false, 'the fault can be ended early');

select public.record_lab_events('[
  {"customer": "cus_acme", "kind": "first", "fields": {}, "at": "2027-01-01T00:00:00Z"},
  {"customer": "cus_acme", "kind": "second", "fields": {"a": 1}, "at": "2027-01-01T00:00:00Z"},
  {"customer": "cus_real", "kind": "not demo", "fields": {}, "at": "2027-01-01T00:00:00Z"}]') as ignore \gset
select is((select count(*) from private.lab_events), 2::bigint, 'only lines about demo teams are kept');
select is(jsonb_path_query_array(public.get_lab(pg_temp.org('acme'), '00000000-0000-4000-8000-000000000001'), '$.events[*].kind'),
  '["second", "first"]', 'the timeline is newest first');
select is(public.get_lab(pg_temp.org('acme'), '00000000-0000-4000-8000-000000000001') -> 'rivalProjectCount', '2', 'the lab knows what is being hidden');
select is(public.get_lab(pg_temp.org('acme'), '00000000-0000-4000-8000-000000000002'), null, 'an outsider has no lab');
select is(public.get_lab(pg_temp.org('acme'), '00000000-0000-4000-8000-000000000003'), null, 'a member cannot break the team');
insert into public.organizations (id, name) values ('d0000000-0000-4000-8000-000000000000', 'Real');
insert into public.memberships values ('d0000000-0000-4000-8000-000000000000', '00000000-0000-4000-8000-000000000001', 'owner');
select is(public.get_lab('d0000000-0000-4000-8000-000000000000', '00000000-0000-4000-8000-000000000001'), null, 'a real team has no lab');

set local role authenticated;
set local request.jwt.claims = '{"sub": "00000000-0000-4000-8000-000000000001"}';
select results_eq(
  $$ select name, role, plan, max_projects, project_count, subscription_status, cancel_at_period_end
     from public.get_workspace(pg_temp.org('acme')) $$,
  $$ values ('Acme Studio', 'owner'::public.org_role, 'pro', 100, 1, 'active'::public.subscription_status, true) $$,
  'the workspace shows the live subscription, not an older one');
select is((select jsonb_path_query_array(teams, '$[*].name') from public.get_workspace(pg_temp.org('acme'))),
  '["Acme Studio", "Globex Labs", "Real"]', 'the switcher lists only the caller''s teams');
select results_eq(
  $$ select plan, subscription_status, project_count from public.get_workspace(pg_temp.org('globex')) $$,
  $$ values ('free', null::public.subscription_status, 1) $$, 'the second team has its own plan');
select is_empty($$ select 1 from public.get_workspace(pg_temp.org('rival')) $$, 'a team the caller is not in returns nothing');
select is_empty($$ select 1 from public.projects where org_id = pg_temp.org('rival') $$, 'and its projects are hidden');
set local request.jwt.claims = '{"sub": "00000000-0000-4000-8000-000000000003"}';
select is((select role::text from public.get_workspace(pg_temp.org('acme'))), 'member', 'the role is the caller''s own');

select * from finish();
rollback;
