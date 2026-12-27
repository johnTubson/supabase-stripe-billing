import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createRateLimiter } from '@/server/billing/rate-limiter';
import { handleStripeWebhook } from '@/server/billing/stripe-webhook';
import { createServiceClient } from '@/server/db/service-client';
import { createDemoServices, type DemoServices } from '@/server/demo/demo-services';
import type { StripeGateway } from '@/server/stripe/gateway';
import { createStripeGateway } from '@/server/stripe/stripe-gateway';

import {
  eventBody,
  FakeStripe,
  stripeError,
  webhookRequest,
  WEBHOOK_SECRET,
} from '../support/fake-stripe';
import { cleanUp, createTeam, createUser, env, query, service, type TestUser } from './supabase';

let fake: FakeStripe;
let stripe: StripeGateway;
let services: DemoServices;
let visitor: TestUser;
let orgId: string;
let customerId: string;
const visitors: string[] = [];
const background: Promise<void>[] = [];

const defer = (work: () => Promise<void>): void => {
  background.push(work());
};

async function settle(): Promise<void> {
  while (background.length > 0) await Promise.all(background.splice(0));
}

async function deliver(customer: string): Promise<void> {
  const { store, worker, log } = services;
  await handleStripeWebhook(webhookRequest(eventBody(customer)), {
    stripe,
    store,
    worker,
    log,
    defer,
  });
  await settle();
}

async function subscribeTeam(org: string): Promise<string> {
  const customer = `cus_${randomUUID()}`;
  await service
    .from('billing_customers')
    .insert({ org_id: org, stripe_customer_id: customer })
    .throwOnError();
  fake.putSubscription({ id: `sub_${randomUUID()}`, customer, status: 'active' });
  await deliver(customer);
  return customer;
}

async function savedStatus(org = orgId): Promise<string | undefined> {
  const { data } = await service
    .from('subscriptions')
    .select('status')
    .eq('org_id', org)
    .throwOnError();
  return data[0]?.status;
}

async function outcomes(kind: string): Promise<unknown[]> {
  await settle();
  const state = await services.demo.getLab(orgId, visitor.id);
  return (state?.events ?? [])
    .filter((event) => event.kind === kind)
    .map((event) => event.fields.outcome)
    .toReversed();
}

beforeEach(async () => {
  for (const level of ['info', 'warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation(() => undefined);
  }
  fake = new FakeStripe();
  stripe = createStripeGateway({
    secretKey: 'sk_test_example',
    webhookSecret: WEBHOOK_SECRET,
    fetch: fake.fetch,
  });
  const client = createServiceClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SECRET_KEY);
  services = createDemoServices(client, stripe, createRateLimiter(client), WEBHOOK_SECRET, defer);
  visitor = await createUser();
  visitors.push(visitor.id);
  orgId = (await services.demo.start(visitor.id)) ?? '';
  customerId = await subscribeTeam(orgId);
});

afterAll(async () => {
  vi.restoreAllMocks();
  await query(
    `delete from public.organizations o using private.demo_labs l
     join public.memberships m using (org_id)
     where m.user_id = any($1) and o.id in (l.org_id, l.rival_org_id)`,
    [visitors],
  );
  await cleanUp();
});

describe('losing a webhook', () => {
  it('leaves the app wrong, then the reconciler repairs it and logs both versions', async () => {
    const actor = { orgId, userId: visitor.id };
    expect(await services.lab.run(actor, 'drop_and_cancel')).toBe('done');
    await deliver(customerId);

    const broken = await services.lab.view(actor);
    expect(broken?.stripe?.map(({ status }) => status)).toEqual(['canceled']);
    expect(await savedStatus()).toBe('active');

    expect(await services.lab.run(actor, 'reconcile')).toBe('done');
    expect(await savedStatus()).toBe('canceled');
    const repaired = await services.lab.view(actor);
    expect(repaired?.state.droppingUntil).toBeNull();
    expect(repaired?.state.repairs).toMatchObject([
      { before: [{ status: 'active' }], after: [{ status: 'canceled' }] },
    ]);
  });

  it('drops nothing for other teams, not even the same visitor’s second one', async () => {
    const { data } = await service
      .from('memberships')
      .select('org_id')
      .eq('user_id', visitor.id)
      .neq('org_id', orgId)
      .single()
      .throwOnError();
    await services.lab.run({ orgId, userId: visitor.id }, 'drop_and_cancel');

    await subscribeTeam(data.org_id);
    expect(await savedStatus(data.org_id)).toBe('active');
  });

  it('delivers again once the ten minutes are over', async () => {
    await services.lab.run({ orgId, userId: visitor.id }, 'drop_and_cancel');
    await query(
      `update private.demo_labs set drop_webhooks_until = now() - interval '1 second'
       where org_id = $1`,
      [orgId],
    );
    await deliver(customerId);
    expect(await savedStatus()).toBe('canceled');
  });

  it('stops dropping when Stripe refuses to cancel', async () => {
    fake.intercept = ({ resource }, answer) =>
      resource === 'cancel' ? stripeError(400, 'invalid_request_error') : answer();
    const run = services.lab.run({ orgId, userId: visitor.id }, 'drop_and_cancel');
    await expect(run).rejects.toThrow();
    expect(await services.demo.isWebhookDropped(customerId)).toBe(false);
  });
});

describe('the other experiments', () => {
  it('syncs once when the same webhook arrives three times', async () => {
    const before = await outcomes('sync_finished');
    await services.lab.run({ orgId, userId: visitor.id }, 'send_three');
    expect((await outcomes('webhook_received')).slice(1).toSorted()).toEqual([
      'duplicate',
      'duplicate',
      'queued',
    ]);
    expect(await outcomes('sync_finished')).toHaveLength(before.length + 1);
  });

  it('rejects the write of a worker that lost its lease', async () => {
    await services.lab.run({ orgId, userId: visitor.id }, 'stall_worker');
    expect(await outcomes('sync_finished')).toEqual(['changed', 'unchanged', 'lease_lost']);
    expect(await savedStatus()).toBe('active');
  });

  it('says so when Stripe cannot be asked', async () => {
    fake.intercept = () => stripeError(400, 'invalid_request_error');
    const view = await services.lab.view({ orgId, userId: visitor.id });
    expect(view).toMatchObject({ stripe: null, state: { customerId } });
  });
});

describe('who may use the lab', () => {
  it('refuses strangers and plain members without touching Stripe', async () => {
    const [stranger, member] = await Promise.all([createUser(), createUser()]);
    await service
      .from('memberships')
      .insert({ org_id: orgId, user_id: member.id, role: 'member' })
      .throwOnError();
    const requests = fake.requests.length;
    for (const { id: userId } of [stranger, member]) {
      expect(await services.lab.run({ orgId, userId }, 'drop_and_cancel')).toBe('forbidden');
      expect(await services.lab.view({ orgId, userId })).toBeNull();
    }
    expect(fake.requests).toHaveLength(requests);
  });

  it('stops a team that will not stop, and only that team', async () => {
    const actor = { orgId, userId: visitor.id };
    await query('insert into private.rate_limits (org_id, action, used) values ($1, $2, 40)', [
      orgId,
      'lab',
    ]);
    const requests = fake.requests.length;
    expect(await services.lab.run(actor, 'send_three')).toBe('too_many');
    expect(fake.requests).toHaveLength(requests);

    const other = await createUser();
    visitors.push(other.id);
    const otherOrg = (await services.demo.start(other.id)) ?? '';
    await subscribeTeam(otherOrg);
    expect(await services.lab.run({ orgId: otherOrg, userId: other.id }, 'send_three')).toBe(
      'done',
    );
  });

  it('refuses a team that is not part of the demo, even to its owner', async () => {
    const team = await createTeam(visitor);
    const actor = { orgId: team.orgId, userId: visitor.id };
    expect(await services.lab.run(actor, 'drop_and_cancel')).toBe('forbidden');
  });

  it('hides the rival team from the visitor and still counts its projects', async () => {
    const lab = await services.demo.getLab(orgId, visitor.id);
    const { data } = await visitor.client
      .from('projects')
      .select('id')
      .eq('org_id', lab?.rivalOrgId ?? '')
      .throwOnError();
    expect(data).toEqual([]);
    expect(lab?.rivalProjectCount).toBe(2);
  });
});
