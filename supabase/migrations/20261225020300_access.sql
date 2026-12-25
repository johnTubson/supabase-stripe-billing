create function authz.grace_ends_at(p_past_due_since timestamptz) returns timestamptz
language sql stable set search_path = '' as $$
  select p_past_due_since + interval '168 hours';
$$;

create function authz.access_level(
  p_status public.subscription_status, p_past_due_since timestamptz, p_now timestamptz
) returns text
language sql stable set search_path = '' as $$
  select case p_status
    when 'active' then 'full'
    when 'trialing' then 'full'
    when 'past_due' then
      case when p_now < authz.grace_ends_at(p_past_due_since) then 'grace' else 'none' end
    else 'none'
  end;
$$;

-- Worked out on read, so a grace period ends on time without a job. The best live plan wins.
create function authz.org_access(p_org uuid, p_now timestamptz)
returns table (plan text, max_projects integer, grace_ends_at timestamptz)
language sql stable set search_path = '' as $$
  select x.plan, x.max_projects, x.grace_ends_at from (
    select f.rank, f.plan, f.max_projects,
           case when a.level = 'grace' then authz.grace_ends_at(s.past_due_since) end as grace_ends_at
    from public.subscriptions s
    cross join lateral (
      select authz.access_level(s.status, s.past_due_since, p_now) as level
    ) a
    join public.plans p on p.stripe_price_id = s.price_id
    join public.plan_features f on f.plan = p.plan
    where s.org_id = p_org and a.level <> 'none'
    union all
    select f.rank, f.plan, f.max_projects, null from public.plan_features f where f.plan = 'free'
  ) x
  order by x.rank desc, x.grace_ends_at desc nulls first
  limit 1;
$$;

create function public.get_org_access(p_org uuid)
returns table (plan text, max_projects integer, grace_ends_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  if p_org is null or not exists (select 1 from authz.my_org_ids() id where id = p_org) then
    raise exception 'not_a_member' using errcode = '42501';
  end if;
  return query select a.plan, a.max_projects, a.grace_ends_at
    from authz.org_access(p_org, now()) a;
end;
$$;

revoke execute on function
  authz.grace_ends_at(timestamptz),
  authz.access_level(public.subscription_status, timestamptz, timestamptz),
  authz.org_access(uuid, timestamptz),
  public.get_org_access(uuid)
from public;
grant execute on function public.get_org_access(uuid) to authenticated;
