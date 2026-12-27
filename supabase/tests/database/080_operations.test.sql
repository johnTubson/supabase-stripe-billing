begin;
select plan(35);

create function pg_temp.id(p_kind text, p_n integer) returns uuid language sql immutable as $$
  select (p_kind || '0000000-0000-4000-8000-00000000000' || p_n)::uuid;
$$;
delete from vault.secrets where name in ('app_url', 'sync_secret');
delete from private.sync_queue;
delete from private.job_runs;
delete from net.http_request_queue;
update public.organizations set created_at = now();

insert into auth.users (id, is_anonymous, created_at) values
  (pg_temp.id('0', 1), true, now() - interval '25 hours'),
  (pg_temp.id('0', 2), true, now() - interval '23 hours'),
  (pg_temp.id('0', 3), true, now() - interval '25 hours'),
  (pg_temp.id('0', 4), false, now() - interval '25 hours'),
  (pg_temp.id('0', 5), false, now() - interval '25 hours'),
  (pg_temp.id('0', 6), true, now() - interval '23 hours');
insert into public.organizations (id, name, is_demo, created_at) values
  (pg_temp.id('a', 1), 'Old demo', true, now() - interval '25 hours'),
  (pg_temp.id('a', 2), 'New demo', true, now() - interval '23 hours'),
  (pg_temp.id('a', 3), 'Old real', false, now() - interval '25 hours'),
  (pg_temp.id('a', 4), 'Older demo, never paid', true, now() - interval '26 hours');
insert into public.memberships values
  (pg_temp.id('a', 1), pg_temp.id('0', 1), 'owner'), (pg_temp.id('a', 2), pg_temp.id('0', 2), 'owner'),
  (pg_temp.id('a', 2), pg_temp.id('0', 3), 'member'), (pg_temp.id('a', 3), pg_temp.id('0', 4), 'owner');
insert into public.billing_customers (org_id, stripe_customer_id) values
  (pg_temp.id('a', 1), 'cus_old'), (pg_temp.id('a', 3), 'cus_real');

-- Schedules
select is(private.call_app('/x'), null, 'without its secrets the database calls nobody');
select vault.create_secret('https://app.test', 'app_url') as ignore \gset
select is(private.call_app('/x'), null, 'one of the two secrets is not enough');
select vault.create_secret('sssh', 'sync_secret') as ignore \gset
select is(private.sweep_if_due(), null, 'nothing due, so the app is left asleep');
select public.request_sync('cus_old', 'webhook', 60) as ignore \gset
select is(private.sweep_if_due(), null, 'a job for later does not wake it');
update private.sync_queue set next_attempt_at = now(), attempts = 8;
select is(private.sweep_if_due(), null, 'nor does a stopped job');
update private.sync_queue set attempts = 7, done_seq = requested_seq;
select is(private.sweep_if_due(), null, 'nor does a finished one');
update private.sync_queue set done_seq = 0;
select isnt(private.sweep_if_due(), null, 'a due job wakes it');
select results_eq(
  $$ select url, method::text, headers ->> 'Authorization' from net.http_request_queue $$,
  $$ values ('https://app.test/api/internal/sync', 'POST', 'Bearer sssh') $$,
  'with the address and secret from Vault');
select is_empty(
  $$ select p.proname, r.role from pg_proc p, (values ('service_role'), ('authenticated'), ('anon')) r (role)
     where p.pronamespace = 'private'::regnamespace and has_function_privilege(r.role, p.oid, 'execute') $$,
  'no API role can run the scheduled functions');

-- Health
set local role service_role;
select results_eq('select * from public.get_health()',
  'values (0, 0, null::timestamptz, null::timestamptz)', 'a job that is due now is not late');
reset role;
update private.sync_queue set next_attempt_at = now() - interval '5 minutes';
select is((select oldest_due_seconds from public.get_health()), 300, 'the age of the oldest due job is reported');
update private.sync_queue set attempts = 8;
select results_eq('select oldest_due_seconds, stopped_jobs from public.get_health()', 'values (0, 1)',
  'a stopped job is counted as stopped, not late');
update private.sync_queue set lease_expires_at = now() + interval '1 minute';
select is((select stopped_jobs from public.get_health()), 0, 'its last attempt may still be running');
update private.sync_queue set lease_expires_at = now() - interval '1 second';
select is((select stopped_jobs from public.get_health()), 1, 'a worker that died on the last attempt is noticed');
update private.sync_queue set done_seq = requested_seq;
select is((select stopped_jobs from public.get_health()), 0, 'finished jobs are not counted');

-- Limits
set local role service_role;
select results_eq(
  $$ select public.use_rate_limit(pg_temp.id('a', 1), 'lab', 2, 60) from generate_series(1, 3) $$,
  'values (true), (true), (false)', 'the third use of two is refused');
select ok(public.use_rate_limit(pg_temp.id('a', 1), 'billing', 2, 60), 'each action has its own count');
select ok(public.use_rate_limit(pg_temp.id('a', 2), 'lab', 2, 60), 'each team has its own count');
update private.rate_limits set window_started_at = now() - interval '59 seconds';
select ok(not public.use_rate_limit(pg_temp.id('a', 1), 'lab', 2, 60), 'the limit lasts the whole window');
select is((select window_started_at from private.rate_limits where org_id = pg_temp.id('a', 1) and action = 'lab'),
  now() - interval '59 seconds', 'and trying again does not extend it');
update private.rate_limits set window_started_at = now() - interval '60 seconds';
select results_eq(
  $$ select public.use_rate_limit(pg_temp.id('a', 1), 'lab', 2, 60) from generate_series(1, 3) $$,
  'values (true), (true), (false)', 'then a new count starts');

-- Cleanup
select results_eq('select * from public.list_expired_demo_teams(10)',
  $$ values (pg_temp.id('a', 4), null), (pg_temp.id('a', 1), 'cus_old') $$,
  'only demo teams older than a day are listed, oldest first');
select is((select count(*) from public.list_expired_demo_teams(1)), 1::bigint, 'the list has a limit');
select public.delete_expired_demo_teams(array[pg_temp.id('a', 1), pg_temp.id('a', 2), pg_temp.id('a', 3)]) as ignore \gset
select set_eq(
  $$ select name from public.organizations where id in (select pg_temp.id('a', g) from generate_series(1, 4) g) $$,
  $$ values ('New demo'), ('Old real'), ('Older demo, never paid') $$,
  'a new or real team survives even when asked for, and an unlisted one is left alone');
select is(public.finish_demo_cleanup(), 1, 'one visitor is deleted');
reset role;
select set_eq(
  $$ select id from auth.users where id in (select pg_temp.id('0', g) from generate_series(1, 6) g) $$,
  $$ values (pg_temp.id('0', 2)), (pg_temp.id('0', 3)), (pg_temp.id('0', 4)), (pg_temp.id('0', 5)), (pg_temp.id('0', 6)) $$,
  'new visitors, those still in a team and real users stay, with or without a team');
select is((select last_cleanup_at from public.get_health()), now(), 'the cleanup is noted');
select is((select last_reconcile_at from public.get_health()), null, 'and is not taken for a reconcile');
select public.queue_differences('[]', 0) as ignore \gset
select is((select last_reconcile_at from public.get_health()), now(), 'a comparison is noted');
update private.job_runs set finished_at = now() - interval '1 day';
select public.queue_differences('[]', 0) as ignore \gset
select public.finish_demo_cleanup() as ignore \gset
select results_eq('select last_reconcile_at, last_cleanup_at from public.get_health()',
  'values (now(), now())', 'later runs move the times forward');

-- Team cap
set local role authenticated;
set local request.jwt.claims = '{"sub": "00000000-0000-4000-8000-000000000002", "is_anonymous": true}';
select lives_ok($$ select public.create_organization('Team ' || g) from generate_series(1, 9) g $$,
  'a user can own ten teams');
select throws_ok($$ select public.create_organization('One more') $$, 'P0001', 'team_limit_reached',
  'but not eleven');
set local request.jwt.claims = '{"sub": "00000000-0000-4000-8000-000000000003"}';
select lives_ok($$ select public.create_organization('Mine') $$, 'other users are not affected');
reset role;
select is((select count(*) from public.organizations where name like 'Team %' and is_demo), 9::bigint,
  'teams a visitor makes through the API are cleaned up too');
select is((select is_demo from public.organizations where name = 'Mine'), false, 'a real user''s are not');

select * from finish();
rollback;
