create role anon; create role authenticated; create role service_role bypassrls;
create schema auth; grant usage on schema auth to authenticated, service_role;
create table auth.users(id uuid primary key);
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.uid',true),'')::uuid$$;
