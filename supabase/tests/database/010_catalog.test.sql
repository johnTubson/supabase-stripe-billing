-- Rules every table and function must follow, so a new one that forgets them fails the build.
begin;
select plan(9);

select is_empty(
  $$ select format('%s.%s', schemaname, tablename) from pg_tables
     where schemaname in ('public', 'private') and not rowsecurity $$,
  'every table in public and private has row level security'
);

select is_empty(
  $$ select format('%s: %s', viewname, schemaname) from pg_views
     where schemaname = 'public' $$,
  'there are no views in public, because a view skips the row level security of its caller'
);

select results_eq(
  $$ select table_name::text collate "default",
            string_agg(privilege_type::text, ',' order by privilege_type::text) collate "default"
     from information_schema.role_table_grants
     where grantee = 'authenticated' and table_schema in ('public', 'private')
     group by 1 order by 1 $$,
  $$ values ('memberships', 'SELECT'), ('organizations', 'SELECT'), ('plan_features', 'SELECT'),
            ('plans', 'SELECT'), ('projects', 'DELETE,SELECT'), ('subscriptions', 'SELECT') $$,
  'signed-in users have exactly these table privileges'
);

select results_eq(
  $$ select table_name::text collate "default", column_name::text collate "default",
            privilege_type::text collate "default"
     from information_schema.role_column_grants
     where grantee = 'authenticated' and table_schema in ('public', 'private')
       and privilege_type <> 'SELECT' $$,
  $$ values ('projects', 'name', 'UPDATE') $$,
  'signed-in users can write exactly one column'
);

select is_empty(
  $$ select table_name, column_name, privilege_type from information_schema.role_column_grants
     where grantee in ('anon', 'PUBLIC') and table_schema in ('public', 'private')
     union all
     select table_name, null, privilege_type from information_schema.role_table_grants
     where grantee in ('anon', 'PUBLIC') and table_schema in ('public', 'private') $$,
  'signed-out visitors have no table privileges'
);

select results_eq(
  $$ select format('%I.%I', n.nspname, p.proname) collate "default"
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname in ('public', 'private', 'authz')
       and has_function_privilege('authenticated', p.oid, 'execute')
     order by 1 $$,
  $$ values ('authz.my_managed_org_ids'), ('authz.my_org_ids'), ('public.add_member'),
            ('public.change_role'), ('public.create_organization'), ('public.create_project'),
            ('public.get_org_access'), ('public.get_workspace'),
            ('public.remove_member') $$,
  'signed-in users can call exactly these functions'
);

select is_empty(
  $$ select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname in ('public', 'private', 'authz')
       and has_function_privilege('anon', p.oid, 'execute') $$,
  'signed-out visitors can call no functions'
);

select is_empty(
  $$ select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname in ('public', 'private', 'authz')
       and not coalesce(p.proconfig @> array['search_path=""'], false) $$,
  'every function pins an empty search_path'
);

select is_empty(
  $$ select c.conrelid::regclass, c.conname from pg_constraint c
     join pg_namespace n on n.oid = c.connamespace
     where c.contype = 'f' and n.nspname in ('public', 'private')
       and not exists (
         select 1 from pg_index i
         where i.indrelid = c.conrelid and i.indpred is null
           and (i.indkey::smallint[])[0:cardinality(c.conkey) - 1] @> c.conkey
       ) $$,
  'every foreign key has a supporting index'
);

select * from finish();
rollback;
