-- p_user must come from a verified session: the caller is the server, so auth.uid() is not set.
create function public.get_billing_account(p_org uuid, p_user uuid)
returns table (stripe_customer_id text, pro_price_id text)
language plpgsql stable set search_path = '' as $$
begin
  if not exists (
    select 1 from public.memberships m
    where m.org_id = p_org and m.user_id = p_user and m.role in ('owner', 'admin')
  ) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return query select
    (select c.stripe_customer_id from public.billing_customers c where c.org_id = p_org),
    (select min(p.stripe_price_id) from public.plans p where p.plan = 'pro');
end;
$$;

-- Returns the customer that is stored, which is the first one if two requests race.
create function public.save_billing_customer(p_org uuid, p_customer text) returns text
language sql set search_path = '' as $$
  insert into public.billing_customers as c (org_id, stripe_customer_id)
  values (p_org, p_customer)
  on conflict (org_id) do update set stripe_customer_id = c.stripe_customer_id
  returning c.stripe_customer_id;
$$;

-- p_subscriptions must be the account's complete list (status = all, every page). A row whose
-- status is null could not be read, so it always differs and the customer's own sync reports why.
-- Stripe leaves test-clock customers out of that list. They get a sync that finds no change.
create function public.queue_differences(p_subscriptions jsonb, p_delay_seconds integer)
returns integer
language sql set search_path = '' as $$
  with remote as materialized (
    select x.*, c.org_id
    from jsonb_to_recordset(p_subscriptions) as x (
      id text, customer text, status public.subscription_status, price_id text,
      cancel_at_period_end boolean, current_period_end timestamptz, past_due_since timestamptz
    )
    join public.billing_customers c on c.stripe_customer_id = x.customer
  ), differing as (
    select r.customer
    from remote r
    left join public.subscriptions s on s.id = r.id and s.org_id = r.org_id
    where (r.status, r.price_id, r.cancel_at_period_end, r.current_period_end, r.past_due_since)
      is distinct from
      (s.status, s.price_id, s.cancel_at_period_end, s.current_period_end, s.past_due_since)
      or s.id is null
    union
    select c.stripe_customer_id
    from public.subscriptions s
    join public.billing_customers c on c.org_id = s.org_id
    where s.status <> 'canceled' and not exists (select 1 from remote r where r.id = s.id)
  ), queued as materialized (
    select public.request_sync(d.customer, 'reconcile', p_delay_seconds) from differing d
  )
  select count(*)::integer from queued;
$$;

revoke execute on function
  public.get_billing_account(uuid, uuid),
  public.save_billing_customer(uuid, text),
  public.queue_differences(jsonb, integer)
from public, anon, authenticated;
grant execute on function
  public.get_billing_account(uuid, uuid),
  public.save_billing_customer(uuid, text),
  public.queue_differences(jsonb, integer)
to service_role;
