create table public.projects (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  name text not null check (length(name) <= 80 and length(btrim(name)) > 0),
  created_at timestamptz not null default now()
);
create index projects_org_id_created_at_id_idx on public.projects (org_id, created_at desc, id desc);

alter table public.projects enable row level security;
grant select, delete on public.projects to authenticated;
-- Column grant: a project can be renamed but never moved to another team.
grant update (name) on public.projects to authenticated;
grant select, insert, update, delete on public.projects to service_role;

create policy projects_select_member on public.projects
  for select to authenticated using (org_id in (select authz.my_org_ids()));
create policy projects_update_member on public.projects
  for update to authenticated using (org_id in (select authz.my_org_ids()))
  with check (org_id in (select authz.my_org_ids()));
create policy projects_delete_manager on public.projects
  for delete to authenticated using (org_id in (select authz.my_managed_org_ids()));

-- Locks the team so limit and last-owner checks cannot race, then returns the caller's role.
-- The role is read again after the lock because it may have changed while waiting.
create function authz.lock_org_as_member(p_org uuid) returns public.org_role
language plpgsql set search_path = '' as $$
declare
  v_role public.org_role;
begin
  perform 1 from public.organizations o
  where o.id = p_org and o.id in (select authz.my_org_ids())
  for no key update;

  select m.role into v_role from public.memberships m
  where m.org_id = p_org and m.user_id = (select auth.uid());
  if v_role is null then
    raise exception 'not_a_member' using errcode = '42501';
  end if;
  return v_role;
end;
$$;

create function authz.require_another_owner(p_org uuid, p_user uuid) returns void
language plpgsql set search_path = '' as $$
begin
  if not exists (
    select 1 from public.memberships m
    where m.org_id = p_org and m.user_id <> p_user and m.role = 'owner'
  ) then
    raise exception 'last_owner' using errcode = 'P0001';
  end if;
end;
$$;

create function public.create_organization(p_name text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := (select auth.uid());
  v_org uuid;
begin
  if v_user is null then
    raise exception 'not_signed_in' using errcode = '42501';
  end if;
  insert into public.organizations (name, is_demo)
  values (p_name, coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false))
  returning id into v_org;
  insert into public.memberships (org_id, user_id, role) values (v_org, v_user, 'owner');
  return v_org;
end;
$$;

create function public.add_member(p_org uuid, p_user uuid, p_role public.org_role) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_caller public.org_role := authz.lock_org_as_member(p_org);
begin
  if not (v_caller = 'owner' or (v_caller = 'admin' and p_role = 'member')) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  insert into public.memberships (org_id, user_id, role) values (p_org, p_user, p_role);
end;
$$;

create function public.change_role(p_org uuid, p_user uuid, p_role public.org_role) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_caller public.org_role := authz.lock_org_as_member(p_org);
begin
  if v_caller <> 'owner' then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_role <> 'owner' then
    perform authz.require_another_owner(p_org, p_user);
  end if;
  update public.memberships m set role = p_role where m.org_id = p_org and m.user_id = p_user;
  if not found then
    raise exception 'member_not_found' using errcode = 'P0001';
  end if;
end;
$$;

create function public.remove_member(p_org uuid, p_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_caller public.org_role := authz.lock_org_as_member(p_org);
  v_target public.org_role;
begin
  select m.role into v_target from public.memberships m
  where m.org_id = p_org and m.user_id = p_user;
  if v_target is null then
    raise exception 'member_not_found' using errcode = 'P0001';
  end if;
  if not (
    v_caller = 'owner'
    or p_user = (select auth.uid())
    or (v_caller = 'admin' and v_target = 'member')
  ) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if v_target = 'owner' then
    perform authz.require_another_owner(p_org, p_user);
  end if;
  delete from public.memberships m where m.org_id = p_org and m.user_id = p_user;
end;
$$;

create function public.create_project(p_org uuid, p_name text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_project uuid;
begin
  perform authz.lock_org_as_member(p_org);
  if (select count(*) from public.projects p where p.org_id = p_org)
     >= (select a.max_projects from authz.org_access(p_org, now()) a) then
    raise exception 'project_limit_reached' using errcode = 'P0001';
  end if;
  insert into public.projects (org_id, name) values (p_org, p_name) returning id into v_project;
  return v_project;
end;
$$;

revoke execute on function
  authz.lock_org_as_member(uuid),
  authz.require_another_owner(uuid, uuid),
  public.create_organization(text),
  public.add_member(uuid, uuid, public.org_role),
  public.change_role(uuid, uuid, public.org_role),
  public.remove_member(uuid, uuid),
  public.create_project(uuid, text)
from public;
grant execute on function
  public.create_organization(text),
  public.add_member(uuid, uuid, public.org_role),
  public.change_role(uuid, uuid, public.org_role),
  public.remove_member(uuid, uuid),
  public.create_project(uuid, text)
to authenticated;
