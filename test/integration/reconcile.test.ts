import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  eventBody,
  FakeStripe,
  stripeError,
  webhookRequest,
  type FakeSubscription,
} from '../support/fake-stripe';
import { cleanUp, createCustomers, query, service } from './supabase';
import { TestApp } from './test-app';

// Anything saved by an earlier run would be missing from the fake and count as a difference.
beforeAll(async () => {
  await service.from('subscriptions').delete().neq('id', '').throwOnError();
});
afterAll(cleanUp);

let stripe: FakeStripe;
let app: TestApp;
let customer: string;
let saved: FakeSubscription;

beforeEach(async () => {
  await service.from('subscriptions').delete().neq('id', '').throwOnError();
  stripe = new FakeStripe();
  app = new TestApp(stripe);
  [customer = ''] = await createCustomers(1);
  saved = { id: `sub_${randomUUID()}`, customer, status: 'active' };
  stripe.putSubscription(saved);
  await deliverWebhook();
  app.logs.length = 0;
});

async function deliverWebhook(): Promise<void> {
  await app.receive(webhookRequest(eventBody(customer)));
  await app.settle();
}

async function reconcileAndRepair(): Promise<void> {
  await app.reconcile();
  await app.sweep();
}

async function drift(): Promise<unknown[]> {
  const rows = await query(
    `select d.before_state as before, d.after_state as after from private.drift_log d
     join public.billing_customers c using (org_id) where c.stripe_customer_id = $1 order by d.id`,
    [customer],
  );
  return rows;
}

const queued = (): unknown[] =>
  app.logs.filter((line) => line.event === 'reconcile_finished').map((line) => line.queued);

const DAY = 86_400;
const FINALIZED = Date.UTC(2027, 0, 1) / 1000;

describe('a lost webhook', () => {
  it.each<[string, () => void, Record<string, unknown>]>([
    [
      'customer.subscription.updated (cancelling)',
      () => stripe.putSubscription({ ...saved, cancel_at_period_end: true }),
      { cancel_at_period_end: true },
    ],
    [
      'customer.subscription.updated (new price)',
      () => stripe.putSubscription({ ...saved, price: 'price_other' }),
      { price_id: 'price_other' },
    ],
    [
      'customer.subscription.updated (renewal)',
      () => stripe.putSubscription({ ...saved, current_period_end: FINALIZED }),
      { current_period_end: '2027-01-01T00:00:00+00:00' },
    ],
    [
      'customer.subscription.deleted',
      () => stripe.putSubscription({ ...saved, status: 'canceled' }),
      { status: 'canceled' },
    ],
    [
      'invoice.payment_failed',
      () => {
        stripe.putSubscription({ ...saved, status: 'past_due' });
        stripe.putOpenInvoice({
          id: 'in_1',
          customer,
          subscription: saved.id,
          finalized_at: FINALIZED,
        });
      },
      { status: 'past_due', past_due_since: '2027-01-01T00:00:00+00:00' },
    ],
    [
      'any event, for a subscription Stripe no longer lists',
      () => stripe.deleteSubscription(saved.id),
      { status: 'canceled' },
    ],
  ])('%s is repaired and logged once', async (_event, change, expected) => {
    change();

    await reconcileAndRepair();
    await reconcileAndRepair();

    expect(await drift()).toMatchObject([
      { before: [{ id: saved.id, status: 'active' }], after: [expected] },
    ]);
    expect(queued()).toEqual([1, 0]);
  });

  it('customer.subscription.created is repaired and logged once', async () => {
    const second = { ...saved, id: `sub_${randomUUID()}` };
    stripe.putSubscription({ ...saved, status: 'canceled' });
    await deliverWebhook();
    stripe.putSubscription(second);

    await reconcileAndRepair();
    await reconcileAndRepair();

    expect(await drift()).toHaveLength(1);
    expect(queued()).toEqual([1, 0]);
  });

  it('invoice.paid after a failed payment is repaired and logged once', async () => {
    stripe.putSubscription({ ...saved, status: 'past_due' });
    stripe.putOpenInvoice({ id: 'in_1', customer, subscription: saved.id, finalized_at: 0 });
    await deliverWebhook();
    stripe.putSubscription(saved);

    await reconcileAndRepair();
    await reconcileAndRepair();

    expect(await drift()).toMatchObject([
      { before: [{ status: 'past_due' }], after: [{ status: 'active', past_due_since: null }] },
    ]);
  });
});

describe('not a lost webhook', () => {
  it('changes nothing when everything matches', async () => {
    await reconcileAndRepair();

    expect(queued()).toEqual([0]);
    expect(await drift()).toEqual([]);
  });

  it('a webhook that arrives late repairs the difference without a drift entry', async () => {
    stripe.putSubscription({ ...saved, status: 'canceled' });

    await app.reconcile(120);
    await app.sweep();
    expect(app.outcomes('sync_finished')).toEqual([]);

    await deliverWebhook();
    expect(app.outcomes('sync_finished')).toEqual(['changed']);
    expect(await drift()).toEqual([]);
  });

  it('a customer on a test clock keeps its subscription, though Stripe does not list it', async () => {
    stripe.putSubscription({ ...saved, test_clock: true });

    await reconcileAndRepair();

    expect(app.outcomes('sync_finished')).toEqual(['unchanged']);
    expect(await drift()).toEqual([]);
  });
});

describe('the Stripe list', () => {
  it('is read in pages, not once per customer', async () => {
    const customers = await createCustomers(5);
    stripe.pageSize = 2;
    customers.forEach((id, index) => {
      stripe.putSubscription({ id: `sub_page_${index}_${id}`, customer: id, status: 'active' });
    });
    const before = stripe.requests.length;

    await app.reconcile();

    expect(stripe.requests.slice(before).map(({ page }) => page)).toEqual([1, 2, 3]);
    expect(stripe.requests.at(-1)?.params.has('customer')).toBe(false);
    expect(queued()).toEqual([5]);
    await app.sweep();
  });

  it('queues nothing when a page is missing, because absent would look canceled', async () => {
    stripe.pageSize = 1;
    stripe.putSubscription({ id: 'sub_other_app', customer: 'cus_other_app', status: 'active' });
    stripe.intercept = ({ page }, answer) => (page === 2 ? stripeError(500) : answer());

    await reconcileAndRepair();

    expect(app.logs).toMatchObject([
      { level: 'error', event: 'reconcile_failed', code: 'stripe_unavailable' },
    ]);
  });

  it('one unreadable subscription does not stop the others from being repaired', async () => {
    const [broken = '', undated = ''] = await createCustomers(2);
    stripe.putSubscription({ id: `sub_${broken}`, customer: broken, status: 'active', items: 2 });
    stripe.putSubscription({ id: `sub_${undated}`, customer: undated, status: 'past_due' });
    stripe.putSubscription({ ...saved, status: 'canceled' });
    stripe.putOpenInvoice({ id: 'in_x', customer, subscription: null, finalized_at: DAY });

    await reconcileAndRepair();

    expect(queued()).toEqual([3]);
    expect(await drift()).toHaveLength(1);
    const failures = app.logs.filter((line) => line.event === 'sync_failed');
    expect(new Map(failures.map((line) => [line.customer_id, line.code]))).toEqual(
      new Map([
        [broken, 'stripe_unexpected_response'],
        [undated, 'past_due_without_open_invoice'],
      ]),
    );
  });
});
