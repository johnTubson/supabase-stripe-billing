begin;
select plan(25);

insert into auth.users (id) values
  ('00000000-0000-4000-8000-000000000001'), ('00000000-0000-4000-8000-000000000002'),
  ('00000000-0000-4000-8000-000000000003'), ('00000000-0000-4000-8000-000000000004');
insert into public.organizations (id, name) values
  ('a0000000-0000-4000-8000-000000000000', 'A'), ('b0000000-0000-4000-8000-000000000000', 'B');
insert into public.memberships values
  ('a0000000-0000-4000-8000-000000000000', '00000000-0000-4000-8000-000000000001', 'owner'),
  ('a0000000-0000-4000-8000-000000000000', '00000000-0000-4000-8000-000000000002', 'admin'),
  ('a0000000-0000-4000-8000-000000000000', '00000000-0000-4000-8000-000000000003', 'member'),
  ('b0000000-0000-4000-8000-000000000000', '00000000-0000-4000-8000-000000000004', 'owner');
delete from public.plans;
insert into public.plans (stripe_price_id, plan) values ('price_test', 'pro');
-- Other local teams would be reported as missing from the lists below.
delete from public.subscriptions;

create function pg_temp.account(p_user integer) returns text language sql as $$
  select coalesce(stripe_customer_id, 'none') || ' ' || pro_price_id
  from public.get_billing_account('a0000000-0000-4000-8000-000000000000',
    ('00000000-0000-4000-8000-00000000000' || p_user)::uuid);
$$;
create function pg_temp.sub(p_changes jsonb default '{}') returns jsonb language sql as $$
  select jsonb_build_array('{"id": "sub_test", "customer": "cus_test_a", "status": "past_due",
    "price_id": "price_test", "cancel_at_period_end": false,
    "current_period_end": "2027-01-31T00:00:00Z", "past_due_since": "2027-01-01T00:00:00Z"}'::jsonb
    || p_changes);
$$;
create function pg_temp.job() returns text language sql as $$
  select reason || case when next_attempt_at > now() then ' later' else ' now' end
  from private.sync_queue where stripe_customer_id = 'cus_test_a' and requested_seq > done_seq;
$$;

set local role service_role;

select is(pg_temp.account(1), 'none price_test', 'an owner can manage billing');
select is(pg_temp.account(2), 'none price_test', 'an admin can manage billing');
select throws_ok('select pg_temp.account(3)', '42501', 'forbidden', 'a member cannot');
select throws_ok('select pg_temp.account(4)', '42501', 'forbidden', 'another team''s owner cannot');

select is(public.save_billing_customer('a0000000-0000-4000-8000-000000000000', 'cus_test_a'),
  'cus_test_a', 'the first customer is saved');
select is(public.save_billing_customer('a0000000-0000-4000-8000-000000000000', 'cus_second'),
  'cus_test_a', 'a second one never replaces it');
select is(pg_temp.account(1), 'cus_test_a price_test', 'the saved customer is returned');

select is(public.queue_differences(pg_temp.sub('{"customer": "cus_unknown"}'), 0), 0,
  'a customer of another app is ignored');
select is(
  public.queue_differences('[{"id": "sub_test", "customer": "cus_test_a"}]', 120), 1,
  'a subscription that is neither readable nor saved is queued');
delete from private.sync_queue;
select is(public.queue_differences(pg_temp.sub(), 120), 1, 'a subscription we never saved is queued');
select is(pg_temp.job(), 'reconcile later', 'the repair waits for a slow webhook');
select public.request_sync('cus_test_a', 'webhook') as ignore \gset
select is(pg_temp.job(), 'webhook now', 'the webhook takes the job over and runs it');
select is(public.queue_differences(pg_temp.sub(), 120), 1, 'a reconcile may find the same difference');
select is(pg_temp.job(), 'webhook now', 'but it neither delays nor relabels a waiting webhook');

select public.apply_customer_snapshot('cus_test_a',
  (select lease_token from public.claim_sync_jobs(1, 60, 'cus_test_a')), pg_temp.sub()) as ignore \gset
select is(public.queue_differences(pg_temp.sub(), 0), 0, 'matching data queues nothing');
select public.queue_differences(pg_temp.sub('{"status": "unpaid"}'), 120) as ignore \gset
select is(pg_temp.job(), 'reconcile later', 'a customer that synced before waits too');

select is(public.queue_differences(pg_temp.sub(c.change), 0), 1, format('a difference in %s is found', c.name))
from (values
  ('status', '{"status": "unpaid"}'::jsonb), ('price', '{"price_id": "price_other"}'),
  ('cancellation', '{"cancel_at_period_end": true}'),
  ('period end', '{"current_period_end": "2027-02-28T00:00:00Z"}'),
  ('past due date', '{"past_due_since": "2027-01-02T00:00:00Z"}'),
  ('a row that could not be read', '{"status": null}')
) as c (name, change);

select is(public.queue_differences('[]', 0), 1, 'a live subscription missing from Stripe is queued');
update public.subscriptions set status = 'canceled';
select is(public.queue_differences('[]', 0), 0, 'a canceled one is not');
insert into public.organizations (id, name) values ('c0000000-0000-4000-8000-000000000000', 'C');
select throws_ok(
  $$ select public.save_billing_customer('c0000000-0000-4000-8000-000000000000', 'cus_test_a') $$,
  '23505', null, 'two teams cannot share a customer');

select * from finish();
rollback;
