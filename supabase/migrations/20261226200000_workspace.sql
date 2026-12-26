-- Everything the app shell shows, in one round trip. Runs as the caller, so row level security
-- applies: a team the caller is not in returns no row.
create function public.get_workspace(p_org uuid) returns table (
  name text, role public.org_role, plan text, max_projects integer, grace_ends_at timestamptz,
  project_count integer, subscription_status public.subscription_status,
  cancel_at_period_end boolean, current_period_end timestamptz, teams jsonb
)
language sql stable set search_path = '' as $$
  select o.name, m.role, a.plan, a.max_projects, a.grace_ends_at,
         (select count(*)::integer from public.projects p where p.org_id = o.id),
         s.status, s.cancel_at_period_end, s.current_period_end,
         (select jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name) order by t.name, t.id)
          from (select x.id, x.name from public.organizations x order by x.name, x.id limit 50) t)
  from public.organizations o
  join public.memberships m on m.org_id = o.id and m.user_id = (select auth.uid())
  cross join lateral public.get_org_access(o.id) a
  left join lateral (
    select x.status, x.cancel_at_period_end, x.current_period_end
    from public.subscriptions x
    where x.org_id = o.id and x.status not in ('canceled', 'incomplete_expired')
    order by x.status in ('active', 'trialing') desc, x.current_period_end desc nulls last
    limit 1
  ) s on true
  where o.id = p_org;
$$;

revoke execute on function public.get_workspace(uuid) from public;
grant execute on function public.get_workspace(uuid) to authenticated;
