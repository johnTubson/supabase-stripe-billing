begin;
select plan(33);

insert into auth.users (id)
select ('00000000-0000-4000-8000-00000000000' || g)::uuid from generate_series(1, 6) g;

-- Runs one statement as a user and returns its value, or the error message.
create function pg_temp.act(p_user integer, p_sql text, p_claims jsonb default '{}') returns text
language plpgsql as $$
declare
  v_result text;
begin
  perform set_config('request.jwt.claims', (p_claims || jsonb_build_object(
    'sub', '00000000-0000-4000-8000-00000000000' || p_user, 'role', 'authenticated'))::text, true);
  perform set_config('role', 'authenticated', true);
  execute p_sql into v_result;
  perform set_config('role', 'postgres', true);
  return coalesce(nullif(v_result, ''), 'ok');
exception when others then return sqlerrm;
end;
$$;
create function pg_temp.u(p integer) returns text language sql as $$
  select quote_literal('00000000-0000-4000-8000-00000000000' || p);
$$;
create temp table t (org uuid);
create function pg_temp.team(p_user integer, p_fn text, p_args text default '') returns text
language sql as $$
  select pg_temp.act(p_user, format('select public.%s(%L%s)', p_fn, (select org from t), p_args));
$$;

insert into t select pg_temp.act(1, $$select public.create_organization('Team')$$)::uuid;
select results_eq(
  'select role::text, user_id::text from public.memberships join t on org = org_id',
  $$ values ('owner', '00000000-0000-4000-8000-000000000001') $$,
  'creating a team makes the caller its owner'
);
select is((select is_demo from public.organizations join t on org = id), false,
  'a normal user gets a normal team');
create temp table demo as
  select pg_temp.act(6, $$select public.create_organization('Demo')$$, '{"is_anonymous": true}')::uuid as org;
select is((select is_demo from public.organizations join demo on org = id), true,
  'an anonymous user gets a demo team');
select matches(pg_temp.act(1, $$select public.create_organization('  ')$$), 'name_check',
  'a blank team name is rejected');

select is(pg_temp.act(null, $$select public.create_organization('x')$$), 'not_signed_in',
  'a session without a user cannot create a team');

select is(pg_temp.team(1, 'add_member', ',' || pg_temp.u(2) || $$,'admin'$$), 'ok', 'owner adds an admin');
select is(pg_temp.team(2, 'add_member', ',' || pg_temp.u(3) || $$,'member'$$), 'ok', 'admin adds a member');
select is(pg_temp.team(2, 'add_member', ',' || pg_temp.u(4) || $$,'admin'$$), 'forbidden', 'admin cannot add an admin');
select is(pg_temp.team(2, 'add_member', ',' || pg_temp.u(4) || $$,'owner'$$), 'forbidden', 'admin cannot add an owner');
select is(pg_temp.team(3, 'add_member', ',' || pg_temp.u(4) || $$,'member'$$), 'forbidden', 'member cannot add anyone');
select is(pg_temp.team(5, 'add_member', ',' || pg_temp.u(5) || $$,'member'$$), 'not_a_member', 'outsider cannot add themselves');

select is(pg_temp.team(3, 'change_role', ',' || pg_temp.u(3) || $$,'owner'$$), 'forbidden', 'member cannot promote themselves');
select is(pg_temp.team(2, 'change_role', ',' || pg_temp.u(2) || $$,'owner'$$), 'forbidden', 'admin cannot promote themselves');
select is(pg_temp.team(5, 'change_role', ',' || pg_temp.u(5) || $$,'owner'$$), 'not_a_member', 'outsider cannot change roles');
select is(pg_temp.team(1, 'change_role', ',' || pg_temp.u(1) || $$,'member'$$), 'last_owner', 'last owner cannot step down');
select isnt(pg_temp.team(1, 'change_role', ',' || pg_temp.u(1) || ',null'), 'ok', 'a null role is rejected');
select is(pg_temp.team(1, 'change_role', ',' || pg_temp.u(5) || $$,'admin'$$), 'member_not_found', 'changing a non-member fails');

select is(pg_temp.team(1, 'remove_member', ',' || pg_temp.u(1)), 'last_owner', 'last owner cannot leave');
select is(pg_temp.team(3, 'remove_member', ',' || pg_temp.u(2)), 'forbidden', 'member cannot remove others');
select is(pg_temp.team(2, 'remove_member', ',' || pg_temp.u(1)), 'forbidden', 'admin cannot remove an owner');
select is(pg_temp.team(5, 'remove_member', ',' || pg_temp.u(3)), 'not_a_member', 'outsider cannot remove members');
select is(pg_temp.team(3, 'remove_member', ',' || pg_temp.u(3)), 'ok', 'member can leave');
select is(pg_temp.team(1, 'add_member', ',' || pg_temp.u(3) || $$,'member'$$), 'ok', 'owner adds a member');
select is(pg_temp.team(2, 'remove_member', ',' || pg_temp.u(3)), 'ok', 'admin removes a member');

select is(pg_temp.team(1, 'change_role', ',' || pg_temp.u(2) || $$,'owner'$$), 'ok', 'owner promotes a second owner');
select is(pg_temp.team(1, 'remove_member', ',' || pg_temp.u(1)), 'ok', 'an owner can leave once another exists');

select is(pg_temp.team(5, 'create_project', $$,'x'$$), 'not_a_member', 'outsider cannot create a project');
select results_eq(
  $$ select pg_temp.team(2, 'create_project', ',''p''') ~ '^[0-9a-f-]{36}$' from generate_series(1, 3) $$,
  $$ values (true), (true), (true) $$, 'the free plan allows three projects');
select is(pg_temp.team(2, 'create_project', $$,'x'$$), 'project_limit_reached', 'the fourth is refused');

insert into public.plans (stripe_price_id, plan) values ('price_test', 'pro');
insert into public.subscriptions (id, org_id, status, price_id, cancel_at_period_end)
select 'sub_test', org, 'active', 'price_test', false from t;
select isnt(pg_temp.team(2, 'create_project', $$,'x'$$), 'project_limit_reached', 'pro allows more');

update public.subscriptions set status = 'canceled' where id = 'sub_test';
select is((select count(*) from public.projects join t on org = org_id), 4::bigint,
  'dropping to free deletes nothing');
select is(pg_temp.team(2, 'create_project', $$,'x'$$), 'project_limit_reached',
  'a team over the limit cannot add');
select is(
  pg_temp.act(2, 'with d as (delete from public.projects returning 1) select count(*) from d'),
  '4', 'a team over the limit can still delete');

select * from finish();
rollback;
