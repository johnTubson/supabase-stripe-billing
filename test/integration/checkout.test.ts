import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import type { SubscriptionStatus } from '@/server/stripe/gateway';

import { eventBody, FakeStripe, stripeError, webhookRequest } from '../support/fake-stripe';
import { cleanUp, createFreeTeam, createUser, service, type TestUser } from './supabase';
import { APP_URL, TestApp } from './test-app';

afterAll(cleanUp);

let stripe: FakeStripe;
let app: TestApp;
let owner: TestUser;
let orgId: string;

beforeEach(async () => {
  stripe = new FakeStripe();
  app = new TestApp(stripe);
  owner = await createUser();
  orgId = await createFreeTeam(owner);
});

async function savedCustomer(): Promise<string | undefined> {
  const { data } = await service
    .from('billing_customers')
    .select('stripe_customer_id')
    .eq('org_id', orgId)
    .maybeSingle()
    .throwOnError();
  return data?.stripe_customer_id;
}

/** A local database may also list a real test price. */
async function proPrice(): Promise<string | undefined> {
  const { data } = await service
    .from('plans')
    .select('stripe_price_id')
    .eq('plan', 'pro')
    .order('stripe_price_id')
    .limit(1)
    .throwOnError();
  return data[0]?.stripe_price_id;
}

async function plan(): Promise<string | undefined> {
  const { data } = await owner.client.rpc('get_org_access', { p_org: orgId }).throwOnError();
  return data[0]?.plan;
}

async function subscribeOnce(): Promise<string> {
  expect((await app.subscribe(owner.id, orgId)).status).toBe(200);
  const customer = await savedCustomer();
  if (customer === undefined) throw new Error('no customer was saved');
  return customer;
}

const requestsTo = (resource: string): number =>
  stripe.requests.filter((request) => request.resource === resource).length;

describe('starting checkout', () => {
  it('saves the customer before Stripe can send events about it', async () => {
    let savedWhenCheckoutOpened: string | undefined;
    stripe.intercept = async ({ resource }, answer) => {
      if (resource === 'checkout') savedWhenCheckoutOpened = await savedCustomer();
      return answer();
    };

    const response = await app.subscribe(owner.id, orgId);

    expect(await response.json()).toEqual({
      url: expect.stringMatching(/^https:\/\/stripe\.test\/checkout\//) as unknown,
    });
    expect(stripe.createdCustomers).toEqual([savedWhenCheckoutOpened]);
    const params = stripe.requests.at(-1)?.params;
    expect(Object.fromEntries(params ?? [])).toEqual({
      mode: 'subscription',
      customer: savedWhenCheckoutOpened,
      client_reference_id: orgId,
      'line_items[0][price]': await proPrice(),
      'line_items[0][quantity]': '1',
      success_url: `${APP_URL}/api/billing/return?org=${orgId}`,
      cancel_url: `${APP_URL}/app/${orgId}/billing`,
    });
  });

  it('double-clicking Subscribe creates one customer', async () => {
    stripe.intercept = async (_request, answer) => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      return answer();
    };

    const responses = await Promise.all([1, 2, 3].map(() => app.subscribe(owner.id, orgId)));

    expect(responses.map(({ status }) => status)).toEqual([200, 200, 200]);
    expect(stripe.createdCustomers).toEqual([await savedCustomer()]);
  });

  it.each<[SubscriptionStatus, number]>([
    ['active', 409],
    ['trialing', 409],
    ['past_due', 409],
    ['unpaid', 409],
    ['paused', 409],
    ['incomplete', 200],
    ['incomplete_expired', 200],
    ['canceled', 200],
  ])('with a subscription that is %s answers %i', async (status, expected) => {
    const customer = await subscribeOnce();
    const id = `sub_${randomUUID()}`;
    stripe.putSubscription({ id, customer, status });
    stripe.putOpenInvoice({ id: 'in_1', customer, subscription: id, finalized_at: 1_800_000_000 });

    expect((await app.subscribe(owner.id, orgId)).status).toBe(expected);
    expect(requestsTo('checkout')).toBe(expected === 409 ? 1 : 2);
  });

  it('repairs the plan when it refuses a team whose webhook was lost', async () => {
    const customer = await subscribeOnce();
    stripe.putSubscription({ id: `sub_${randomUUID()}`, customer, status: 'active' });
    expect(await plan()).toBe('free');

    const response = await app.subscribe(owner.id, orgId);
    expect(await response.json()).toEqual({ error: 'already_subscribed' });
    await app.sweep();
    expect(await plan()).toBe('pro');
  });

  it('hides why Stripe failed from the visitor and logs the code', async () => {
    stripe.intercept = () => stripeError(400, 'invalid_request_error');

    const response = await app.subscribe(owner.id, orgId);

    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: 'payment_provider_failed' });
    expect(app.logs).toMatchObject([{ level: 'error', code: 'stripe_request_rejected' }]);
    expect(await savedCustomer()).toBeUndefined();
  });

  it.each([undefined, null, 7, 'not-a-uuid'])('refuses the team id %j', async (bad) => {
    expect((await app.subscribe(owner.id, bad)).status).toBe(400);
  });
});

describe('who can manage billing', () => {
  it.each<['admin' | 'member' | 'outsider' | 'visitor', number]>([
    ['admin', 200],
    ['member', 403],
    ['outsider', 403],
    ['visitor', 401],
  ])('%s gets %i from checkout and the portal', async (actor, status) => {
    const user = await createUser();
    if (actor === 'admin' || actor === 'member') {
      await owner.client
        .rpc('add_member', { p_org: orgId, p_user: user.id, p_role: actor })
        .throwOnError();
    }
    await subscribeOnce();
    const before = stripe.requests.length;
    const userId = actor === 'visitor' ? null : user.id;

    expect((await app.subscribe(userId, orgId)).status).toBe(status);
    expect((await app.openPortal(userId, orgId)).status).toBe(status);
    if (status !== 200) expect(stripe.requests).toHaveLength(before);
  });
});

describe('customer portal', () => {
  it('opens for the saved customer', async () => {
    const customer = await subscribeOnce();

    const response = await app.openPortal(owner.id, orgId);

    expect(await response.json()).toEqual({
      url: expect.stringMatching(/^https:\/\/stripe\.test\/portal\//) as unknown,
    });
    expect(stripe.requests.at(-1)?.params.get('customer')).toBe(customer);
  });

  it('is refused before the first checkout', async () => {
    const response = await app.openPortal(owner.id, orgId);

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'no_billing_account' });
  });
});

describe('coming back from checkout', () => {
  it('gives access even when every webhook was lost', async () => {
    const customer = await subscribeOnce();
    stripe.putSubscription({ id: `sub_${randomUUID()}`, customer, status: 'active' });

    const response = await app.returnFromCheckout(owner.id, orgId);
    await app.settle();

    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe(`${APP_URL}/billing/confirm?org=${orgId}`);
    expect(await plan()).toBe('pro');
  });

  it('gives nothing to someone who opens the link without paying', async () => {
    await subscribeOnce();

    await app.returnFromCheckout(owner.id, orgId);
    await app.settle();

    expect(await plan()).toBe('free');
  });

  it('sends anyone else to the start page without asking Stripe', async () => {
    await subscribeOnce();
    const before = stripe.requests.length;
    const outsider = await createUser();

    for (const userId of [null, outsider.id]) {
      const response = await app.returnFromCheckout(userId, orgId);
      expect(response.headers.get('location')).toBe(`${APP_URL}/`);
    }
    await app.settle();
    expect(stripe.requests).toHaveLength(before);
  });

  it('raises an alert when a team ends up with two live subscriptions', async () => {
    const customer = await subscribeOnce();
    stripe.putSubscription({ id: `sub_${randomUUID()}`, customer, status: 'active' });
    stripe.putSubscription({ id: `sub_${randomUUID()}`, customer, status: 'active' });

    await app.receive(webhookRequest(eventBody(customer)));
    await app.settle();

    expect(app.logs).toContainEqual(
      expect.objectContaining({ level: 'error', event: 'multiple_live_subscriptions', live: 2 }),
    );
    expect(await plan()).toBe('pro');
  });
});
