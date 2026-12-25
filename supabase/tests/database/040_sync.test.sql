-- Concurrent cases need several connections and live in test/integration.
begin;
select plan(30);

insert into public.organizations (id, name) values
  ('a0000000-0000-4000-8000-000000000000', 'A'), ('b0000000-0000-4000-8000-000000000000', 'B');
insert into public.billing_customers (org_id, stripe_customer_id) values
  ('a0000000-0000-4000-8000-000000000000', 'cus_test_a'),
  ('b0000000-0000-4000-8000-000000000000', 'cus_test_b');

create function pg_temp.sub(p_status text, p_past_due_since timestamptz default null) returns jsonb
language sql as $$
  select jsonb_build_array(jsonb_build_object(
    'id', 'sub_test', 'status', p_status, 'price_id', 'price_test', 'cancel_at_period_end', false,
    'current_period_end', '2027-01-31T00:00:00Z', 'past_due_since', p_past_due_since));
$$;
create function pg_temp.claim(p_lease integer default 60) returns uuid language sql as $$
  select lease_token from public.claim_sync_jobs(10, p_lease, 'cus_test_a');
$$;
create function pg_temp.status() returns text language sql as $$
  select status::text from public.subscriptions where id = 'sub_test';
$$;
create temp table tok (name text primary key, token uuid);
grant all on tok to service_role;

-- The worker's role, not a superuser, so missing grants show up here.
set local role service_role;

select is(public.ingest_stripe_event('evt_1', 't', 'cus_test_a'), 'queued', 'a new event queues a sync');
select is(public.ingest_stripe_event('evt_1', 't', 'cus_test_a'), 'duplicate', 'the same event is a duplicate');
select is(public.ingest_stripe_event('evt_2', 't', 'cus_unknown'), 'ignored', 'an unknown customer is ignored');
select is(public.ingest_stripe_event('evt_3', 't', null), 'ignored', 'an event with no customer is ignored');
select results_eq(
  $$ select requested_seq, done_seq from private.sync_queue where stripe_customer_id = 'cus_test_a' $$,
  $$ values (1::bigint, 0::bigint) $$, 'only the first delivery asked for a sync');

insert into tok values ('first', pg_temp.claim());
select isnt((select token from tok where name = 'first'), null, 'a due job can be claimed');
select is(pg_temp.claim(), null, 'a leased job cannot be claimed again');
select public.ingest_stripe_event('evt_4', 't', 'cus_test_a') as ignore \gset
select is(public.apply_customer_snapshot('cus_test_a', (select token from tok where name = 'first'), pg_temp.sub('active')),
  'changed', 'the lease holder can write');
select is(pg_temp.status(), 'active', 'the snapshot is saved');
select is(public.apply_customer_snapshot('cus_test_a', (select token from tok where name = 'first'), pg_temp.sub('canceled')),
  'lease_lost', 'a finished lease cannot be reused');

insert into tok values ('stalled', pg_temp.claim(-1));
select isnt((select token from tok where name = 'stalled'), null, 'an event during a sync leaves the job due');
insert into tok values ('takeover', pg_temp.claim());
select isnt((select token from tok where name = 'takeover'), null, 'an expired lease can be taken over');
select is(public.apply_customer_snapshot('cus_test_a', (select token from tok where name = 'takeover'), pg_temp.sub('canceled')),
  'changed', 'the new worker writes the newer state');
select is(public.apply_customer_snapshot('cus_test_a', (select token from tok where name = 'stalled'), pg_temp.sub('active')),
  'lease_lost', 'the stalled worker cannot write');
select is(pg_temp.status(), 'canceled', 'the newer state survives');

select public.request_sync('cus_test_a', 'reconcile') as ignore \gset
select is(public.apply_customer_snapshot('cus_test_a', pg_temp.claim(), pg_temp.sub('active')), 'changed', 'reconcile repairs a difference');
select results_eq(
  $$ select before_state -> 0 ->> 'status', after_state -> 0 ->> 'status' from private.drift_log $$,
  $$ values ('canceled', 'active') $$, 'the repair is logged with both states');
select public.request_sync('cus_test_a', 'reconcile') as ignore \gset
select is(public.apply_customer_snapshot('cus_test_a', pg_temp.claim(), pg_temp.sub('active')), 'unchanged', 'a second run changes nothing');
select public.request_sync('cus_test_a', 'webhook') as ignore \gset
select public.request_sync('cus_test_a', 'reconcile') as ignore \gset
select public.apply_customer_snapshot('cus_test_a', pg_temp.claim(), '[]') as ignore \gset
select is(pg_temp.status(), 'canceled', 'a subscription missing from Stripe is canceled');
select is((select count(*) from private.drift_log), 1::bigint, 'a slow webhook is not logged as drift');

select public.request_sync('cus_test_a', 'webhook') as ignore \gset
select throws_ok(
  $$ select public.apply_customer_snapshot('cus_test_a', pg_temp.claim(), pg_temp.sub('past_due')) $$,
  '23514', null, 'past_due without a start date is rejected');
select is(public.fail_sync_job('cus_test_a', pg_temp.claim(), 'stripe_timeout'), 'retrying', 'a failed job is retried');
select is(pg_temp.claim(), null, 'a failed job waits before retrying');
select results_eq(
  $$ select last_error, next_attempt_at between now() + interval '5 seconds' and now() + interval '10 seconds'
     from private.sync_queue where stripe_customer_id = 'cus_test_a' $$,
  $$ values ('stripe_timeout', true) $$, 'the first retry waits 5 to 10 seconds');

update private.sync_queue set attempts = 7, next_attempt_at = now();
insert into tok values ('eighth', pg_temp.claim(-1));
select isnt((select token from tok where name = 'eighth'), null, 'the eighth attempt runs');
select is(public.fail_sync_job('cus_test_a', gen_random_uuid(), 'x'), 'lease_lost', 'only the lease holder can fail a job');
select is(public.fail_sync_job('cus_test_a', (select token from tok where name = 'eighth'), 'x'),
  'stopped', 'the worker is told when a job stops');
update private.sync_queue set next_attempt_at = now();
select is(pg_temp.claim(), null, 'there is no ninth attempt');
select public.ingest_stripe_event('evt_5', 't', 'cus_test_a') as ignore \gset
select isnt(pg_temp.claim(), null, 'a new event restarts a stopped job');

select is(
  (select count(*) from public.subscriptions where org_id = 'b0000000-0000-4000-8000-000000000000'),
  0::bigint, 'syncing one team never touches another');

select * from finish();
rollback;
