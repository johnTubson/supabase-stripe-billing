import { randomUUID } from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { Client as PostgresClient, type QueryResultRow } from 'pg';

import { parseServerEnv } from '@/server/config/parse-server-env';
import type { Database } from '@/server/db/database.types';

type Client = SupabaseClient<Database>;

export interface TestUser {
  readonly id: string;
  readonly client: Client;
  readonly accessToken: string;
}

export interface TestTeam {
  readonly orgId: string;
  readonly customerId: string;
}

export const env = parseServerEnv(process.env);

function connect(key: string): Client {
  return createClient<Database>(env.NEXT_PUBLIC_SUPABASE_URL, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export const service = connect(env.SUPABASE_SECRET_KEY);

export const LOCAL_DATABASE_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';

/** For the private schema, which the API does not expose. */
export async function query(sql: string, values: readonly unknown[]): Promise<QueryResultRow[]> {
  const client = new PostgresClient({
    connectionString: LOCAL_DATABASE_URL,
    statement_timeout: 10_000,
  });
  await client.connect();
  try {
    return (await client.query<QueryResultRow>(sql, [...values])).rows;
  } finally {
    await client.end();
  }
}

const createdUsers: string[] = [];
const createdTeams: string[] = [];

export async function createUser(): Promise<TestUser> {
  const credentials = { email: `${randomUUID()}@example.com`, password: randomUUID() };
  const created = await service.auth.admin.createUser({ ...credentials, email_confirm: true });
  if (created.error) throw created.error;
  createdUsers.push(created.data.user.id);

  const client = connect(env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY);
  const signedIn = await client.auth.signInWithPassword(credentials);
  if (signedIn.error) throw signedIn.error;
  return { id: created.data.user.id, client, accessToken: signedIn.data.session.access_token };
}

/** A team that has never opened checkout. */
export async function createFreeTeam(owner: TestUser): Promise<string> {
  const team = await owner.client
    .rpc('create_organization', { p_name: 'Test team' })
    .throwOnError();
  createdTeams.push(team.data);
  return team.data;
}

export async function createTeam(owner: TestUser): Promise<TestTeam> {
  const orgId = await createFreeTeam(owner);
  const customerId = `cus_${randomUUID()}`;
  await service
    .from('billing_customers')
    .insert({ org_id: orgId, stripe_customer_id: customerId })
    .throwOnError();
  return { orgId, customerId };
}

/** For bulk fixtures that need no owner. */
export async function createCustomers(count: number): Promise<readonly string[]> {
  const orgs = await service
    .from('organizations')
    .insert(Array.from({ length: count }, () => ({ name: 'Bulk team' })))
    .select('id')
    .throwOnError();
  createdTeams.push(...orgs.data.map((org) => org.id));
  const customers = orgs.data.map((org) => ({
    org_id: org.id,
    stripe_customer_id: `cus_${org.id}`,
  }));
  await service.from('billing_customers').insert(customers).throwOnError();
  return customers.map((customer) => customer.stripe_customer_id);
}

export async function cleanUp(): Promise<void> {
  const teams = createdTeams.splice(0);
  // Batched because the ids travel in the URL.
  for (let start = 0; start < teams.length; start += 100) {
    await service
      .from('organizations')
      .delete()
      .in('id', teams.slice(start, start + 100))
      .throwOnError();
  }
  await Promise.all(createdUsers.splice(0).map((id) => service.auth.admin.deleteUser(id)));
}
