import { describe, expect, it } from 'vitest';

import { InvalidWebhookError, StripeGatewayError } from '@/server/stripe/gateway';
import { createStripeGateway } from '@/server/stripe/stripe-gateway';

import { FakeStripe, sign, stripeError, WEBHOOK_SECRET } from '../support/fake-stripe';

const DAY = 86_400;
const JANUARY = Date.UTC(2027, 0, 1) / 1000;

function setUp(options: { requestTimeoutMs?: number; fetchBudgetMs?: number } = {}): {
  fake: FakeStripe;
  gateway: ReturnType<typeof createStripeGateway>;
} {
  const fake = new FakeStripe();
  const gateway = createStripeGateway({
    secretKey: 'sk_test_example',
    webhookSecret: WEBHOOK_SECRET,
    fetch: fake.fetch,
    ...options,
  });
  return { fake, gateway };
}

async function failureOf(work: Promise<unknown>): Promise<StripeGatewayError> {
  const error: unknown = await work.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  if (error instanceof StripeGatewayError) return error;
  throw new Error('expected a StripeGatewayError', { cause: error });
}

describe('fetchSubscriptions', () => {
  it('reads every page, including canceled subscriptions', async () => {
    const { fake, gateway } = setUp();
    fake.pageSize = 2;
    const ids = ['sub_1', 'sub_2', 'sub_3', 'sub_4', 'sub_5'];
    for (const id of ids) {
      fake.putSubscription({
        id,
        customer: 'cus_a',
        status: id === 'sub_5' ? 'active' : 'canceled',
      });
    }
    fake.putSubscription({ id: 'sub_other', customer: 'cus_b', status: 'active' });

    const subscriptions = await gateway.fetchSubscriptions('cus_a');

    expect(subscriptions.map(({ id }) => id)).toEqual(ids);
    expect(fake.requests.map(({ page }) => page)).toEqual([1, 2, 3]);
  });

  it('counts a cancel date at the period end as canceling', async () => {
    const { fake, gateway } = setUp();
    const base = { customer: 'cus_a', status: 'active', current_period_end: JANUARY } as const;
    fake.putSubscription({ ...base, id: 'sub_flag', cancel_at_period_end: true });
    fake.putSubscription({ ...base, id: 'sub_date', cancel_at: JANUARY });
    fake.putSubscription({ ...base, id: 'sub_later', cancel_at: JANUARY + DAY });
    fake.putSubscription({ ...base, id: 'sub_plain' });

    const subscriptions = await gateway.fetchSubscriptions('cus_a');

    expect(subscriptions.map(({ cancelAtPeriodEnd }) => cancelAtPeriodEnd)).toEqual([
      true,
      true,
      false,
      false,
    ]);
  });

  it('dates a failed payment from the oldest open invoice of that subscription', async () => {
    const { fake, gateway } = setUp();
    fake.pageSize = 2;
    fake.putSubscription({ id: 'sub_auto', customer: 'cus_a', status: 'past_due' });
    fake.putSubscription({ id: 'sub_mail', customer: 'cus_a', status: 'past_due' });
    const invoice = (id: string, subscription: string | null, day: number): void => {
      fake.putOpenInvoice({
        id,
        customer: 'cus_a',
        subscription,
        finalized_at: JANUARY + day * DAY,
      });
    };
    invoice('in_1', 'sub_auto', 30);
    invoice('in_2', 'sub_auto', 2);
    invoice('in_3', null, 0);
    fake.putOpenInvoice({
      id: 'in_4',
      customer: 'cus_a',
      subscription: 'sub_mail',
      finalized_at: JANUARY,
      due_date: JANUARY + 14 * DAY,
    });

    const subscriptions = await gateway.fetchSubscriptions('cus_a');

    expect(subscriptions.map(({ pastDueSince }) => pastDueSince?.toISOString())).toEqual([
      '2027-01-03T00:00:00.000Z',
      '2027-01-15T00:00:00.000Z',
    ]);
    expect(fake.requests.filter(({ resource }) => resource === 'invoices')).toHaveLength(2);
  });

  it('refuses past_due without a date instead of guessing one', async () => {
    const { fake, gateway } = setUp();
    fake.putSubscription({ id: 'sub_1', customer: 'cus_a', status: 'past_due' });

    expect(await failureOf(gateway.fetchSubscriptions('cus_a'))).toMatchObject({
      code: 'past_due_without_open_invoice',
      detail: 'sub_1',
    });
  });

  it.each([
    ['a rate limit', stripeError(429, 'invalid_request_error'), 'stripe_rate_limited'],
    ['an outage', stripeError(503), 'stripe_unavailable'],
    ['a refused key', stripeError(401, 'invalid_request_error'), 'stripe_request_rejected'],
    ['a body that is not JSON', new Response('<html>'), 'stripe_unavailable'],
    [
      'an unknown status',
      Response.json({ data: [{ id: 'sub_1', status: 'frozen' }], has_more: false }),
      'stripe_unexpected_response',
    ],
    ['an endless list', Response.json({ data: [], has_more: true }), 'stripe_unexpected_response'],
  ])('names %s once, without retrying inside the lease', async (_name, response, code) => {
    const { fake, gateway } = setUp();
    fake.intercept = () => response;

    expect((await failureOf(gateway.fetchSubscriptions('cus_a'))).code).toBe(code);
    expect(fake.requests).toHaveLength(1);
  });

  it('names the wrong fields but never their values', async () => {
    const { fake, gateway } = setUp();
    fake.intercept = () =>
      Response.json({ data: [{ id: 'sub_1', status: 'private@example.com' }], has_more: false });

    const { detail } = await failureOf(gateway.fetchSubscriptions('cus_a'));
    expect(detail).toContain('0.status');
    expect(detail).not.toContain('private@example.com');
  });

  it('gives up on a request that hangs', async () => {
    const { fake, gateway } = setUp({ requestTimeoutMs: 20 });
    fake.intercept = () => new Promise<never>(() => undefined);

    expect((await failureOf(gateway.fetchSubscriptions('cus_a'))).code).toBe('stripe_unreachable');
  });

  it('stops paging when the budget is spent, so it cannot outlive the lease', async () => {
    const { fake, gateway } = setUp({ fetchBudgetMs: 30 });
    fake.pageSize = 1;
    for (let index = 0; index < 50; index += 1) {
      fake.putSubscription({ id: `sub_${index}`, customer: 'cus_a', status: 'canceled' });
    }
    fake.intercept = async (_request, answer) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return answer();
    };

    const failure = await failureOf(gateway.fetchSubscriptions('cus_a'));
    expect(failure.code).toBe('stripe_deadline_exceeded');
    expect(fake.requests.length).toBeLessThan(5);
  });
});

describe('readEvent', () => {
  function read(object: Record<string, unknown>): unknown {
    const body = JSON.stringify({ id: 'evt_1', object: 'event', type: 't', data: { object } });
    return setUp().gateway.readEvent(body, sign(body));
  }

  it.each([
    ['an id', { object: 'invoice', id: 'in_1', customer: 'cus_a' }, 'cus_a'],
    ['an expanded customer', { object: 'invoice', customer: { id: 'cus_a' } }, 'cus_a'],
    ['the customer itself', { object: 'customer', id: 'cus_a' }, 'cus_a'],
    ['a null customer', { object: 'charge', id: 'ch_1', customer: null }, null],
    ['no customer at all', { object: 'balance' }, null],
  ])('finds the customer in %s', (_name, object, customerId) => {
    expect(read(object)).toEqual({ id: 'evt_1', type: 't', customerId });
  });

  it('refuses a signed body that is not an event', () => {
    for (const body of ['not json', '{}', JSON.stringify({ id: 'evt_1', type: 't' })]) {
      expect(() => setUp().gateway.readEvent(body, sign(body))).toThrow(
        new InvalidWebhookError('bad_payload'),
      );
    }
  });
});
