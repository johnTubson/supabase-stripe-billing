-- `private` and `authz` are not exposed through the API (see api.schemas in config.jsonc).
create schema private;
create schema authz;
revoke all on schema private, authz from public;
grant usage on schema private to service_role;
grant usage on schema authz to authenticated;

-- Supabase grants every new object in public to the API roles. Here access is always explicit.
alter default privileges for role postgres in schema public
  revoke all on tables from anon, authenticated, service_role;
alter default privileges for role postgres in schema public
  revoke all on sequences from anon, authenticated, service_role;
alter default privileges for role postgres in schema public
  revoke all on functions from anon, authenticated, service_role;

create type public.org_role as enum ('owner', 'admin', 'member');

create table public.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) <= 80 and length(btrim(name)) > 0),
  is_demo boolean not null default false,
  created_at timestamptz not null default now()
);
create index organizations_demo_created_at_idx on public.organizations (created_at) where is_demo;

create table public.memberships (
  org_id uuid not null references public.organizations (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role public.org_role not null,
  primary key (org_id, user_id)
);
create index memberships_user_id_org_id_idx on public.memberships (user_id, org_id);

-- SECURITY DEFINER so policies on memberships do not recurse into themselves.
create function authz.my_org_ids() returns setof uuid
language sql stable security definer set search_path = '' as $$
  select m.org_id from public.memberships m where m.user_id = (select auth.uid());
$$;

create function authz.my_managed_org_ids() returns setof uuid
language sql stable security definer set search_path = '' as $$
  select m.org_id from public.memberships m
  where m.user_id = (select auth.uid()) and m.role in ('owner', 'admin');
$$;

revoke execute on function authz.my_org_ids(), authz.my_managed_org_ids() from public;
grant execute on function authz.my_org_ids(), authz.my_managed_org_ids() to authenticated;

alter table public.organizations enable row level security;
alter table public.memberships enable row level security;

grant select on public.organizations, public.memberships to authenticated;
grant select, insert, update, delete on public.organizations, public.memberships to service_role;

create policy organizations_select_member on public.organizations
  for select to authenticated using (id in (select authz.my_org_ids()));
create policy memberships_select_member on public.memberships
  for select to authenticated using (org_id in (select authz.my_org_ids()));
