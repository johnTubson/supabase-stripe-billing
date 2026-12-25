import { randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import { Client } from 'pg';
import { afterAll, describe, expect, it } from 'vitest';

import { cleanUp, createCustomers, createTeam, createUser, service } from './supabase';

afterAll(cleanUp);

const LOCAL_DATABASE_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';

/** Opens a transaction that runs with the same role and claims as an API request. */
async function beginAs(userId: string): Promise<Client> {
  const client = new Client({ connectionString: LOCAL_DATABASE_URL, statement_timeout: 10_000 });
  await client.connect();
  await client.query('begin');
  await client.query(
    "select set_config('role', 'authenticated', true), set_config('request.jwt.claims', $1, true)",
    [JSON.stringify({ sub: userId, role: 'authenticated' })],
  );
  return client;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function times<T>(count: number, run: (index: number) => PromiseLike<T>): Promise<T[]> {
  return Promise.all(Array.from({ length: count }, (_, index) => run(index)));
}

describe('concurrent requests', () => {
  it('ten copies of one event queue one sync', async () => {
    const [customer = ''] = await createCustomers(1);
    const event = { p_id: `evt_${randomUUID()}`, p_type: 't', p_customer: customer };

    const outcomes = await times(10, () =>
      service.rpc('ingest_stripe_event', event).throwOnError(),
    );
    expect(outcomes.map((outcome) => outcome.data).sort()).toEqual([
      ...Array<string>(9).fill('duplicate'),
      'queued',
    ]);

    const claims = await times(5, () =>
      service.rpc('claim_sync_jobs', { p_limit: 10, p_customer: customer }).throwOnError(),
    );
    expect(claims.flatMap((claim) => claim.data)).toHaveLength(1);
  });

  it('eight workers share 200 jobs without taking the same one twice', async () => {
    const customers = await createCustomers(200);
    await Promise.all(
      customers.map((p_customer) =>
        service.rpc('request_sync', { p_customer, p_reason: 'webhook' }).throwOnError(),
      ),
    );

    const claims = await times(8, () =>
      service.rpc('claim_sync_jobs', { p_limit: 50 }).throwOnError(),
    );
    const mine = new Set(customers);
    const claimed = claims
      .flatMap((claim) => claim.data.map((job) => job.stripe_customer_id))
      .filter((id) => mine.has(id));
    expect(claimed).toHaveLength(200);
    expect(new Set(claimed).size).toBe(200);
  });

  it('simultaneous requests cannot pass the project limit', async () => {
    const owner = await createUser();
    const { orgId } = await createTeam(owner);

    const results = await times(12, (index) =>
      owner.client.rpc('create_project', { p_org: orgId, p_name: `Project ${index}` }),
    );
    expect(results.filter((result) => result.error === null)).toHaveLength(3);
    expect(new Set(results.flatMap((result) => result.error?.message ?? []))).toEqual(
      new Set(['project_limit_reached']),
    );
  });

  it('two owners leaving at once still leaves one owner', async () => {
    const [first, second] = await Promise.all([createUser(), createUser()]);
    const { orgId } = await createTeam(first);
    await first.client
      .rpc('add_member', { p_org: orgId, p_user: second.id, p_role: 'owner' })
      .throwOnError();

    // Overlapping HTTP calls rarely hit this race, so hold one transaction open across the other.
    const [a, b] = await Promise.all([beginAs(first.id), beginAs(second.id)]);
    try {
      await a.query('select public.remove_member($1, $2)', [orgId, first.id]);
      const secondLeaves = b
        .query('select public.remove_member($1, $2)', [orgId, second.id])
        .then(() => 'left', errorMessage);
      await Promise.race([secondLeaves, setTimeout(500)]);
      await a.query('commit');

      expect(await secondLeaves).toBe('last_owner');
    } finally {
      await Promise.all([a.end(), b.end()]);
    }
  });
});
