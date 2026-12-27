// Proves the pgTAP suite catches real mistakes: breaks one rule at a time in a throwaway copy of
// the local database and expects the suite to fail. A mutation that survives means a missing test.
import { execFile } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';

const TEST_DIR = 'supabase/tests/database';
const TEMPLATE = 'mutation_template';
const project = /"project_id": "([^"]+)"/.exec(readFileSync('supabase/config.jsonc', 'utf8'))?.[1];
const container = `supabase_db_${project}`;

function run(args, input = '') {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'docker',
      ['exec', '-i', container, ...args],
      { timeout: 60_000, maxBuffer: 32 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error && typeof error.code !== 'number') reject(error);
        else resolve({ ok: !error, stdout, stderr });
      },
    );
    child.stdin.end(input);
  });
}

async function admin(database, sql) {
  const args = ['psql', '-qXAt', '-U', 'supabase_admin', '-v', 'ON_ERROR_STOP=1', '-d', database];
  const result = await run(args, sql);
  if (!result.ok) throw new Error(result.stderr);
  return result.stdout.trim();
}

const suites = readdirSync(TEST_DIR)
  .filter((name) => name.endsWith('.test.sql'))
  .sort()
  .map((name) => ({ name, sql: readFileSync(`${TEST_DIR}/${name}`, 'utf8') }));

/** Returns the first failure, or null when every file passes. */
async function firstFailure(database) {
  for (const { name, sql } of suites) {
    const args = ['psql', '-qXAt', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-d', database];
    const { ok, stdout, stderr } = await run(args, sql);
    const failed = /^not ok .*$/m.exec(stdout)?.[0];
    if (failed) return `${name}: ${failed}`;
    if (!ok) return `${name}: ${stderr.trim().split('\n')[0]}`;
    const planned = Number(/^1\.\.(\d+)$/m.exec(stdout)?.[1]);
    const ran = stdout.match(/^ok /gm)?.length ?? 0;
    if (planned !== ran) return `${name}: planned ${planned}, ran ${ran}`;
  }
  return null;
}

const GENERATED = `
  with tables as (
    select format('%I.%I', schemaname, tablename) as name from pg_tables
    where schemaname in ('public', 'private')
  ), functions as (
    select p.oid, p.oid::regprocedure::text as name from pg_proc p
    where p.pronamespace in
      ('public'::regnamespace, 'authz'::regnamespace, 'private'::regnamespace)
  ), roles (role) as (values ('anon'), ('authenticated'))
  select format('alter table %s disable row level security', name) from tables
  union all
  select format('grant %s on %s to %s', privilege, name, role)
  from tables, roles, unnest(array['select', 'insert', 'update', 'delete', 'truncate']) privilege
  where not has_table_privilege(role, name, privilege)
  union all
  select format('alter policy %I on %I.%I using (true)', policyname, schemaname, tablename)
  from pg_policies where schemaname = 'public' and qual <> 'true'
  union all
  select format('drop policy %I on %I.%I', policyname, schemaname, tablename)
  from pg_policies where schemaname = 'public'
  union all
  select format('grant execute on function %s to %s', name, role) from functions, roles
  where not has_function_privilege(role, oid, 'execute')
  union all
  select format('alter function %s reset search_path', name) from functions`;

// Each entry replaces text inside a live function body. A missing match is an error, so these
// cannot silently stop testing anything when the function changes.
const BODY_EDITS = [
  ['public.get_org_access(uuid)', 'p_org is null or not exists', 'false and not exists'],
  [
    'public.add_member(uuid,uuid,org_role)',
    "v_caller = 'admin' and p_role = 'member'",
    "v_caller = 'admin'",
  ],
  ['public.add_member(uuid,uuid,org_role)', "v_caller = 'owner' or", 'true or'],
  ['public.change_role(uuid,uuid,org_role)', "v_caller <> 'owner'", 'false'],
  ['public.change_role(uuid,uuid,org_role)', "v_caller <> 'owner'", "v_caller = 'member'"],
  ['public.change_role(uuid,uuid,org_role)', "p_role <> 'owner'", 'false'],
  ['public.remove_member(uuid,uuid)', "v_caller = 'owner'", 'true'],
  [
    'public.remove_member(uuid,uuid)',
    "v_caller = 'admin' and v_target = 'member'",
    "v_caller = 'admin'",
  ],
  ['public.remove_member(uuid,uuid)', "v_target = 'owner'", 'false'],
  ['authz.lock_org_as_member(uuid)', 'v_role is null', 'false'],
  ['authz.my_managed_org_ids()', "('owner', 'admin')", "('owner', 'admin', 'member')"],
  ['authz.my_org_ids()', 'm.user_id = (select auth.uid())', 'true'],
  ['public.create_project(uuid,text)', '>=', '>'],
  ['public.create_organization(text)', 'v_user is null', 'false'],
  ['authz.access_level(subscription_status,timestamptz,timestamptz)', 'p_now <', 'p_now <='],
  ['authz.org_access(uuid,timestamptz)', 'x.rank desc', 'x.rank asc'],
  ['public.ingest_stripe_event(text,text,text)', 'v_rows = 0', 'false'],
  ['public.claim_sync_jobs(integer,integer,text)', 'q.lease_expires_at is null or', 'true or'],
  ['public.claim_sync_jobs(integer,integer,text)', 'q.attempts < 8', 'true'],
  ['public.fail_sync_job(text,uuid,text)', 'and q.lease_token = p_lease_token', ''],
  ['public.fail_sync_job(text,uuid,text)', 'f.attempts >= 8', 'f.attempts > 8'],
  ['public.apply_customer_snapshot(text,uuid,jsonb)', 'and q.lease_token = p_lease_token', ''],
  [
    'public.apply_customer_snapshot(text,uuid,jsonb)',
    'done_seq = v_job.leased_seq',
    'done_seq = requested_seq',
  ],
  ['public.apply_customer_snapshot(text,uuid,jsonb)', "v_job.reason = 'reconcile'", 'true'],
  ['public.request_sync(text,text,integer)', 'q.requested_seq > q.done_seq and', 'false and'],
  [
    'public.request_sync(text,text,integer)',
    'least(q.next_attempt_at, excluded.next_attempt_at)',
    'excluded.next_attempt_at',
  ],
  ['public.request_sync(text,text,integer)', 'else excluded.next_attempt_at', 'else now()'],
  ['public.get_billing_account(uuid,uuid)', "('owner', 'admin')", "('owner', 'admin', 'member')"],
  ['public.get_billing_account(uuid,uuid)', 'm.user_id = p_user', 'true'],
  [
    'public.save_billing_customer(uuid,text)',
    'stripe_customer_id = c.stripe_customer_id',
    'stripe_customer_id = excluded.stripe_customer_id',
  ],
  ['public.get_workspace(uuid)', 'and m.user_id = (select auth.uid())', ''],
  ['public.get_workspace(uuid)', "x.status in ('active', 'trialing') desc,", ''],
  ['public.get_lab(uuid,uuid)', "m.role in ('owner', 'admin')", 'true'],
  ['public.get_lab(uuid,uuid)', 'm.user_id = p_user', 'true'],
  ['public.set_webhook_drop(uuid,boolean)', 'l.org_id = p_org', 'true'],
  ['public.is_webhook_dropped(text)', 'l.drop_webhooks_until > now()', 'true'],
  ['public.start_demo(uuid)', 'if found then', 'if false then'],
  ['public.queue_differences(jsonb,integer)', "s.status <> 'canceled'", 'true'],
  ['public.queue_differences(jsonb,integer)', "s.status <> 'canceled'", 'false'],
  ['public.queue_differences(jsonb,integer)', 'or s.id is null', ''],
  ['public.queue_differences(jsonb,integer)', '(s.status,', '(r.status,'],
  ['private.sweep_if_due()', 'q.requested_seq > q.done_seq and', ''],
  ['private.sweep_if_due()', 'q.next_attempt_at <= now()', 'true'],
  ['private.sweep_if_due()', 'q.attempts < 8', 'true'],
  ['public.use_rate_limit(uuid,text,integer,integer)', 'r.used <= p_limit', 'r.used < p_limit'],
  ['public.use_rate_limit(uuid,text,integer,integer)', 'then 1 else', 'then r.used + 1 else'],
  [
    'public.use_rate_limit(uuid,text,integer,integer)',
    'then now() else r.window_started_at',
    'then now() else now()',
  ],
  ['public.get_health()', 'q.attempts >= 8', 'q.attempts > 8'],
  ['public.get_health()', 'q.attempts < 8', 'true'],
  ['public.get_health()', 'q.lease_expires_at is null or', 'true or'],
  ['public.list_expired_demo_teams(integer)', 'o.is_demo and', ''],
  ['public.list_expired_demo_teams(integer)', "interval '24 hours'", "interval '1 hour'"],
  ['public.delete_expired_demo_teams(uuid[])', 'and o.is_demo', ''],
  ['public.delete_expired_demo_teams(uuid[])', "interval '24 hours'", "interval '1 hour'"],
  ['public.delete_expired_demo_teams(uuid[])', 'o.id = any(p_orgs) and', ''],
  ['public.finish_demo_cleanup()', 'u.is_anonymous and', ''],
  ['public.finish_demo_cleanup()', "interval '24 hours'", "interval '1 hour'"],
  ['public.finish_demo_cleanup()', 'm.user_id = u.id', 'false'],
  ['public.create_organization(text)', '>= 10', '> 10'],
  ['public.create_organization(text)', 'm.user_id = v_user', 'true'],
  ...['price_id', 'cancel_at_period_end', 'current_period_end', 'past_due_since'].map((column) => [
    'public.queue_differences(jsonb,integer)',
    `s.${column}`,
    `r.${column}`,
  ]),
];

async function bodyEdit([signature, from, to]) {
  const definition = await admin(
    TEMPLATE,
    `set search_path = public; select pg_get_functiondef('${signature}'::regprocedure)`,
  );
  if (definition.split(from).length !== 2) {
    throw new Error(`${signature}: expected exactly one "${from}"`);
  }
  return { label: `${signature}: "${from}" -> "${to}"`, sql: definition.replace(from, () => to) };
}

/** Also clears copies left behind by an interrupted run. */
async function dropCopies() {
  const names = await admin(
    'postgres',
    `select datname from pg_database where datname ~ '^mutation_(template|[0-9]+)$'`,
  );
  for (const name of names.split('\n').filter(Boolean)) {
    await admin('postgres', `drop database if exists ${name} with (force)`);
  }
}

async function check(mutation, database) {
  await admin('postgres', `create database ${database} template ${TEMPLATE}`);
  try {
    await admin(database, mutation.sql);
    return await firstFailure(database);
  } finally {
    await admin('postgres', `drop database ${database} with (force)`);
  }
}

await dropCopies();
await admin('postgres', `create database ${TEMPLATE} template template0`);
const survivors = [];
let total = 0;
try {
  // pg_cron can only exist in one database, so the copy goes without it.
  const skipped = ['--exclude-extension=pg_cron', '--exclude-schema=cron'];
  const dump = await run(['pg_dump', '-U', 'supabase_admin', ...skipped, 'postgres']);
  if (!dump.ok) throw new Error(dump.stderr);
  await admin(TEMPLATE, dump.stdout);
  await admin(TEMPLATE, 'create extension if not exists pgtap with schema extensions');

  const baseline = await firstFailure(TEMPLATE);
  if (baseline) throw new Error(`The suite must pass before mutating: ${baseline}`);

  const generated = (await admin(TEMPLATE, GENERATED)).split('\n');
  const mutations = [
    ...generated.map((sql) => ({ label: sql, sql })),
    ...(await Promise.all(BODY_EDITS.map(bodyEdit))),
  ];
  total = mutations.length;

  const queue = mutations.entries();
  const worker = async () => {
    for (const [index, mutation] of queue) {
      const failure = await check(mutation, `mutation_${index}`);
      if (failure === null) survivors.push(mutation.label);
      if (process.argv.includes('--verbose')) console.log(`${mutation.label}\n    ${failure}`);
    }
  };
  const workers = Array.from({ length: Math.min(4, availableParallelism()) }, worker);
  // Let every worker finish before cleaning up, even when one of them fails.
  const failed = (await Promise.allSettled(workers)).find((result) => result.status === 'rejected');
  if (failed) throw failed.reason;
} finally {
  await dropCopies();
}

console.log(`${total - survivors.length} of ${total} mutations caught`);
if (survivors.length > 0) {
  console.error(`Not caught by any test:\n${survivors.map((label) => `  - ${label}`).join('\n')}`);
  process.exitCode = 1;
}
