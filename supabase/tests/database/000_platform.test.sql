begin;
select plan(5);

select ok(current_setting('server_version_num')::int >= 170000, 'Postgres is version 17 or newer');

select ok(
  exists (select from pg_available_extensions where name = required.name),
  format('extension %s is available', required.name)
)
from (values ('pg_cron'), ('pg_net'), ('supabase_vault'), ('pgcrypto')) as required (name);

select * from finish();
rollback;
