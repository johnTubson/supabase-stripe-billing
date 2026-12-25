begin;
select plan(22);

insert into auth.users (id) values
  ('00000000-0000-4000-8000-000000000001'), ('00000000-0000-4000-8000-000000000002');
insert into public.organizations (id, name) values ('a0000000-0000-4000-8000-000000000000', 'A');
insert into public.memberships values
  ('a0000000-0000-4000-8000-000000000000', '00000000-0000-4000-8000-000000000001', 'member');
insert into public.plans (stripe_price_id, plan) values ('price_test', 'pro');

create function pg_temp.plan_at(p_now timestamptz) returns text language sql as $$
  select plan || case when grace_ends_at is null then '' else ' in grace' end
  from authz.org_access('a0000000-0000-4000-8000-000000000000', p_now);
$$;

select is(pg_temp.plan_at(now()), 'free', 'no subscription means free');

insert into public.subscriptions
  (id, org_id, status, price_id, cancel_at_period_end, past_due_since)
values ('sub_test', 'a0000000-0000-4000-8000-000000000000', 'active', 'price_test', false,
  '2027-01-01T00:00:00Z');

create function pg_temp.plan_for(p_status public.subscription_status) returns text language plpgsql as $$
begin
  update public.subscriptions set status = p_status where id = 'sub_test';
  return pg_temp.plan_at('2027-01-02T00:00:00Z');
end;
$$;
select is(pg_temp.plan_for(s.status), s.expected, format('%s gives %s', s.status, s.expected))
from (values
  ('active'::public.subscription_status, 'pro'), ('trialing', 'pro'), ('past_due', 'pro in grace'),
  ('unpaid', 'free'), ('paused', 'free'), ('canceled', 'free'),
  ('incomplete', 'free'), ('incomplete_expired', 'free')
) as s (status, expected);
select is((select count(*)::integer from unnest(enum_range(null::public.subscription_status))), 8,
  'every status is covered above');

update public.subscriptions set status = 'past_due';
select is(pg_temp.plan_at('2027-01-07T23:59:59Z'), 'pro in grace', 'access lasts until one second before the 7 days end');
select is(pg_temp.plan_at('2027-01-08T00:00:00Z'), 'free', 'access ends exactly at 7 days');
select is(pg_temp.plan_at('2027-01-08T00:00:01Z'), 'free', 'and stays ended one second later');
select is(authz.access_level('past_due', null, now()), 'none', 'an unknown start date gives no access');

update public.subscriptions set status = 'active', cancel_at_period_end = true;
select is(pg_temp.plan_at(now()), 'pro', 'cancelling at period end keeps access');
update public.subscriptions set price_id = 'price_unknown';
select is(pg_temp.plan_at(now()), 'free', 'an unknown price grants nothing');

update public.subscriptions set price_id = 'price_test', status = 'canceled';
insert into public.subscriptions (id, org_id, status, price_id, cancel_at_period_end)
values ('sub_new', 'a0000000-0000-4000-8000-000000000000', 'active', 'price_test', false);
select is(pg_temp.plan_at(now()), 'pro', 'an old canceled subscription does not hide a live one');
update public.subscriptions set status = 'past_due' where id = 'sub_test';
select is(pg_temp.plan_at('2027-01-02T00:00:00Z'), 'pro', 'a healthy subscription beats one in grace');

set local role authenticated;
set local request.jwt.claims = '{"sub": "00000000-0000-4000-8000-000000000001"}';
select results_eq(
  $$ select plan, max_projects from public.get_org_access('a0000000-0000-4000-8000-000000000000') $$,
  $$ values ('pro', 100) $$, 'a member can read their team''s access');
set local request.jwt.claims = '{"sub": "00000000-0000-4000-8000-000000000002"}';
select throws_ok(
  $$ select * from public.get_org_access('a0000000-0000-4000-8000-000000000000') $$,
  '42501', 'not_a_member', 'an outsider cannot');
select throws_ok(
  $$ select * from public.get_org_access('c0000000-0000-4000-8000-000000000000') $$,
  '42501', 'not_a_member', 'a team that does not exist gives the same error');
select throws_ok('select * from public.get_org_access(null)', '42501', 'not_a_member', 'null is refused');

select * from finish();
rollback;
