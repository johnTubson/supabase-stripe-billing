import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { reportHealth } from '@/server/billing/health';
import { createServiceClient } from '@/server/db/service-client';
import { cleanUpDemo } from '@/server/demo/cleanup';
import { createDemoStore } from '@/server/demo/demo-store';
import type { LogFields, Logger } from '@/server/logging/logger';
import { createStripeGateway } from '@/server/stripe/stripe-gateway';

import { FakeStripe, stripeError, WEBHOOK_SECRET } from '../support/fake-stripe';
import { cleanUp, createTeam, createUser, env, query } from './supabase';
import { TestApp } from './test-app';

const client = createServiceClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SECRET_KEY);
const demo = createDemoStore(client);

let fake: FakeStripe;
let logs: (LogFields & { event: string })[];
const log: Logger = (_level, event, fields = {}) => logs.push({ ...fields, event });

beforeEach(async () => {
  fake = new FakeStripe();
  logs = [];
  await query('delete from public.organizations where is_demo', []);
});

afterAll(async () => {
  await query('delete from public.organizations where is_demo', []);
  await query('delete from auth.users where is_anonymous', []);
  await cleanUp();
});

const runCleanup = (batchSize = 50): Promise<void> => {
  const stripe = createStripeGateway({
    secretKey: 'sk_test_example',
    webhookSecret: WEBHOOK_SECRET,
    fetch: fake.fetch,
  });
  return cleanUpDemo({ demo, stripe, log, batchSize });
};

const deletedCustomers = (): (string | null)[] =>
  fake.requests.filter((r) => r.resource === 'delete_customer').map((r) => r.params.get('id'));

/** A visitor as the app creates one: anonymous, with two teams and a customer for the first. */
async function createVisitor(ageHours: number): Promise<{ userId: string; customerId: string }> {
  const userId = randomUUID();
  await query('insert into auth.users (id, is_anonymous, created_at) values ($1, true, $2)', [
    userId,
    new Date(Date.now() - ageHours * 3_600_000),
  ]);
  const orgId = await demo.start(userId);
  const customerId = `cus_${userId}`;
  await query('insert into public.billing_customers (org_id, stripe_customer_id) values ($1, $2)', [
    orgId,
    customerId,
  ]);
  await query(
    `update public.organizations set created_at = $2 where id in (
       select unnest(array[l.org_id, l.rival_org_id]) from private.demo_labs l
       join public.memberships m using (org_id) where m.user_id = $1)`,
    [userId, new Date(Date.now() - ageHours * 3_600_000)],
  );
  return { userId, customerId };
}

const remainingDemoTeams = async (): Promise<unknown> =>
  (await query('select count(*)::int as n from public.organizations where is_demo', []))[0]?.n;

const userExists = async (id: string): Promise<boolean> =>
  (await query('select 1 from auth.users where id = $1', [id])).length === 1;

describe('the daily cleanup', () => {
  it('removes expired visitors everywhere and leaves everyone else alone', async () => {
    const [old, fresh, realOwner] = await Promise.all([
      createVisitor(25),
      createVisitor(1),
      createUser(),
    ]);
    const real = await createTeam(realOwner);

    await runCleanup();

    expect(deletedCustomers()).toEqual([old.customerId]);
    expect(await userExists(old.userId)).toBe(false);
    expect(await userExists(fresh.userId)).toBe(true);
    expect(await remainingDemoTeams()).toBe(3);
    expect(await query('select 1 from public.organizations where id = $1', [real.orgId])).toEqual([
      expect.anything(),
    ]);
    expect(logs).toMatchObject([{ event: 'cleanup_finished', teams: 3 }]);
  });

  it('works through more teams than fit in one batch', async () => {
    await Promise.all([createVisitor(25), createVisitor(26)]);
    await runCleanup(4);
    expect(await remainingDemoTeams()).toBe(0);
    expect(logs).toMatchObject([{ event: 'cleanup_finished', teams: 6 }]);
  });

  it('keeps a team whose customer Stripe did not delete, then finishes the next day', async () => {
    const [stuck, fine] = await Promise.all([createVisitor(25), createVisitor(26)]);
    fake.intercept = ({ params }, answer) =>
      params.get('id') === stuck.customerId ? stripeError(500) : answer();

    await runCleanup();
    expect(await remainingDemoTeams()).toBe(1);
    expect(await userExists(stuck.userId)).toBe(true);
    expect(logs.at(-1)).toMatchObject({ event: 'cleanup_incomplete', teams: 5, failed: 1 });

    fake.intercept = (_request, answer) => answer();
    await runCleanup();
    expect(await remainingDemoTeams()).toBe(0);
    expect(await userExists(fine.userId)).toBe(false);
  });

  it('accepts a customer that is already gone from Stripe', async () => {
    const { customerId } = await createVisitor(25);
    await fake.fetch(`https://stripe.test/v1/customers/${customerId}`, { method: 'DELETE' });
    await runCleanup();
    expect(await remainingDemoTeams()).toBe(0);
  });

  it('lets a visitor start again when their account was deleted', async () => {
    expect(await demo.start(randomUUID())).toBeNull();
  });
});

describe('the billing limit', () => {
  it('answers 429 without asking Stripe, and only for that team', async () => {
    const owner = await createUser();
    const [busy, quiet] = [await createTeam(owner), await createTeam(owner)];
    const app = new TestApp(fake);
    await query(
      `insert into private.rate_limits (org_id, action, used) values ($1, 'billing', 20)`,
      [busy.orgId],
    );

    for (const response of [
      await app.subscribe(owner.id, busy.orgId),
      await app.openPortal(owner.id, busy.orgId),
    ]) {
      expect(response.status).toBe(429);
      expect(await response.json()).toEqual({ error: 'too_many_requests' });
    }
    expect(fake.requests).toEqual([]);
    expect((await app.subscribe(owner.id, quiet.orgId)).status).toBe(200);
  });

  it('cannot be used up by an outsider', async () => {
    const [owner, outsider] = await Promise.all([createUser(), createUser()]);
    const { orgId } = await createTeam(owner);
    expect((await new TestApp(fake).subscribe(outsider.id, orgId)).status).toBe(403);
    expect(await query('select 1 from private.rate_limits where org_id = $1', [orgId])).toEqual([]);
  });
});

describe('the health report', () => {
  beforeEach(() => query('delete from private.sync_queue', []));

  it('is 200 when jobs run on time and names no customer', async () => {
    await runCleanup();
    await new TestApp(fake).reconcile();
    const response = await reportHealth({ client, isDemo: true, log });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const body = z.record(z.string(), z.unknown()).parse(await response.json());
    expect(body).toMatchObject({ status: 'ok', problems: [] });
    expect(Object.keys(body)).toEqual([
      'status',
      'problems',
      'oldestDueSeconds',
      'stoppedJobs',
      'lastReconcileAt',
      'lastCleanupAt',
    ]);
  });

  it('is 503 and says why when the reconciler stops running', async () => {
    await query(
      `insert into private.job_runs values ('reconcile', now() - interval '3 hours')
       on conflict (job) do update set finished_at = excluded.finished_at`,
      [],
    );
    const response = await reportHealth({ client, isDemo: false, log });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      status: 'degraded',
      problems: ['reconcile_overdue'],
    });
  });

  it('is 503 without details when the database is down', async () => {
    const unreachable = createServiceClient('http://127.0.0.1:1', env.SUPABASE_SECRET_KEY);
    const response = await reportHealth({ client: unreachable, isDemo: true, log });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ status: 'down' });
  });
});

// Here and not in pgTAP: the mutation check runs in a copy of the database without pg_cron.
describe('the schedules', () => {
  it('sweeps every minute, reconciles hourly and clears history daily', async () => {
    const jobs = await query(
      'select schedule, command from cron.job where active order by jobname',
      [],
    );
    expect(jobs).toEqual([
      { schedule: '23 3 * * *', command: 'select private.purge_history()' },
      { schedule: '7 * * * *', command: "select private.call_app('/api/internal/reconcile')" },
      { schedule: '* * * * *', command: 'select private.sweep_if_due()' },
    ]);
  });

  it('clears old events and keeps recent ones', async () => {
    const [old, recent] = [`evt_${randomUUID()}`, `evt_${randomUUID()}`];
    await query(
      `insert into private.stripe_events (id, type, outcome, received_at) values
       ($1, 'x', 'ignored', now() - interval '31 days'),
       ($2, 'x', 'ignored', now() - interval '29 days')`,
      [old, recent],
    );
    await query('select private.purge_history()', []);
    const left = await query('select id from private.stripe_events where id = any($1)', [
      [old, recent],
    ]);
    expect(left).toEqual([{ id: recent }]);
  });
});
