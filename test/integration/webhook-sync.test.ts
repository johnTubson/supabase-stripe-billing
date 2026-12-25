import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { handleStripeWebhook } from '@/server/billing/stripe-webhook';
import { createSyncStore, type SyncStore } from '@/server/billing/sync-store';
import { handleSyncTrigger } from '@/server/billing/sync-trigger';
import { createSyncWorker, type SyncWorker } from '@/server/billing/sync-worker';
import { createServiceClient } from '@/server/db/service-client';
import type { LogFields, LogLevel } from '@/server/logging/logger';
import type { StripeGateway, SubscriptionStatus } from '@/server/stripe/gateway';
import { createStripeGateway } from '@/server/stripe/stripe-gateway';

import {
  eventBody,
  FakeStripe,
  sign,
  stripeError,
  WEBHOOK_SECRET,
  webhookRequest,
} from '../support/fake-stripe';
import { cleanUp, createCustomers, env, query, service } from './supabase';

afterAll(cleanUp);

const SYNC_SECRET = 'x'.repeat(32);

/** One running copy of the app. Several can share a Stripe and the database, as in production. */
class TestApp {
  readonly logs: (LogFields & { level: LogLevel; event: string })[] = [];
  private readonly background: Promise<void>[] = [];
  private readonly stripe: StripeGateway;
  private readonly store: SyncStore;
  private readonly worker: SyncWorker;

  constructor(
    fake: FakeStripe,
    { leaseSeconds = 60, requestTimeoutMs = 250, supabaseUrl = env.NEXT_PUBLIC_SUPABASE_URL } = {},
  ) {
    this.stripe = createStripeGateway({
      secretKey: 'sk_test_example',
      webhookSecret: WEBHOOK_SECRET,
      requestTimeoutMs,
      fetch: fake.fetch,
    });
    const client = createServiceClient(supabaseUrl, env.SUPABASE_SECRET_KEY);
    this.store = createSyncStore(client, leaseSeconds);
    this.worker = createSyncWorker({ store: this.store, stripe: this.stripe, log: this.log });
  }

  private readonly log = (level: LogLevel, event: string, fields: LogFields = {}): void => {
    this.logs.push({ ...fields, level, event });
  };

  private readonly defer = (work: () => Promise<void>): void => {
    this.background.push(work());
  };

  receive(request: Request): Promise<Response> {
    const { stripe, store, worker, log, defer } = this;
    return handleStripeWebhook(request, { stripe, store, worker, log, defer });
  }

  triggerSweep(authorization = `Bearer ${SYNC_SECRET}`): Response {
    const request = new Request('http://localhost/api/internal/sync', {
      method: 'POST',
      headers: { authorization },
    });
    return handleSyncTrigger(request, {
      secret: SYNC_SECRET,
      worker: this.worker,
      defer: this.defer,
    });
  }

  async settle(): Promise<void> {
    while (this.background.length > 0) await Promise.all(this.background.splice(0));
  }

  outcomes(event: string): unknown[] {
    return this.logs.filter((line) => line.event === event).map((line) => line.outcome);
  }
}

let stripe: FakeStripe;
let customer: string;
let subscriptionId: string;

beforeEach(async () => {
  stripe = new FakeStripe();
  [customer = ''] = await createCustomers(1);
  subscriptionId = `sub_${randomUUID()}`;
});

function setStripeStatus(status: SubscriptionStatus): void {
  stripe.putSubscription({ id: subscriptionId, customer, status });
}

async function savedStatuses(): Promise<Record<string, string>> {
  const { data } = await service
    .from('subscriptions')
    .select('id, status, organizations!inner(billing_customers!inner(stripe_customer_id))')
    .eq('organizations.billing_customers.stripe_customer_id', customer)
    .throwOnError();
  return Object.fromEntries(data.map((row) => [row.id, row.status]));
}

async function job(): Promise<Record<string, unknown> | undefined> {
  const [row] = await query(
    `select requested_seq > done_seq as due, attempts, last_error, lease_token is not null as leased
     from private.sync_queue where stripe_customer_id = $1`,
    [customer],
  );
  return row;
}

async function savedEvents(): Promise<number> {
  const rows = await query('select id from private.stripe_events where stripe_customer_id = $1', [
    customer,
  ]);
  return rows.length;
}

/** Stands in for waiting out the backoff. */
async function skipBackoff(): Promise<void> {
  await query(
    'update private.sync_queue set next_attempt_at = now() where stripe_customer_id = $1',
    [customer],
  );
}

async function deliver(app: TestApp, body = eventBody(customer)): Promise<void> {
  const response = await app.receive(webhookRequest(body));
  expect(response.status).toBe(200);
}

/** An async gate: the holder waits until the test opens it. */
function gate(): { readonly opened: Promise<void>; readonly open: () => void } {
  let open = (): void => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open: () => open() };
}

describe('webhook signatures', () => {
  it.each<[string, (body: string) => Request]>([
    ['no signature', (body) => webhookRequest(body, null)],
    ['a malformed signature', (body) => webhookRequest(body, 'nonsense')],
    ['the wrong secret', (body) => webhookRequest(body, sign(body, { secret: 'whsec_other' }))],
    ['an expired signature', (body) => webhookRequest(body, sign(body, { ageSeconds: 600 }))],
    ['a body changed after signing', (body) => webhookRequest(`${body} `, sign(body))],
  ])('%s is refused and saves nothing', async (_name, forge) => {
    setStripeStatus('active');
    const app = new TestApp(stripe);

    const response = await app.receive(forge(eventBody(customer)));
    await app.settle();

    expect(response.status).toBe(400);
    expect(await savedEvents()).toBe(0);
    expect(await job()).toBeUndefined();
    expect(stripe.requests).toEqual([]);
  });
});

describe('webhook to saved subscription', () => {
  it('saves what Stripe says now, not what the event says', async () => {
    setStripeStatus('active');
    const app = new TestApp(stripe);

    await deliver(app, eventBody(customer, 'customer.subscription.deleted', undefined, 'canceled'));
    await app.settle();

    expect(await savedStatuses()).toEqual({ [subscriptionId]: 'active' });
    expect(await job()).toMatchObject({ due: false, leased: false });
  });

  it('ten concurrent copies of one event cause one sync', async () => {
    setStripeStatus('active');
    const app = new TestApp(stripe);
    const body = eventBody(customer);

    await Promise.all(Array.from({ length: 10 }, () => deliver(app, body)));
    await app.settle();

    expect(app.outcomes('webhook_received').sort()).toEqual([
      ...Array<string>(9).fill('duplicate'),
      'queued',
    ]);
    expect(app.outcomes('sync_finished')).toEqual(['changed']);
    expect(stripe.requests).toHaveLength(1);
  });

  it('events in every order end in the same state', async () => {
    const lifecycle: readonly [string, SubscriptionStatus][] = [
      ['customer.subscription.created', 'incomplete'],
      ['customer.subscription.updated', 'active'],
      ['customer.subscription.deleted', 'canceled'],
    ];
    const orders = [
      [0, 1, 2],
      [0, 2, 1],
      [1, 0, 2],
      [1, 2, 0],
      [2, 0, 1],
      [2, 1, 0],
    ];
    setStripeStatus('canceled');
    for (const order of orders) {
      await service.from('subscriptions').delete().eq('id', subscriptionId).throwOnError();
      const app = new TestApp(stripe);
      for (const index of order) {
        const [type, status] = lifecycle[index] ?? ['', 'incomplete'];
        await deliver(app, eventBody(customer, type, undefined, status));
        await app.settle();
        expect(await savedStatuses()).toEqual({ [subscriptionId]: 'canceled' });
      }
    }
  });

  it('acknowledges events for customers it does not know', async () => {
    const app = new TestApp(stripe);

    await deliver(app, eventBody(`cus_${randomUUID()}`));
    await app.settle();

    expect(app.outcomes('webhook_received')).toEqual(['ignored']);
    expect(stripe.requests).toEqual([]);
  });

  it('answers 500 when the event cannot be saved, so Stripe sends it again', async () => {
    const app = new TestApp(stripe, { supabaseUrl: 'http://127.0.0.1:9' });

    const response = await app.receive(webhookRequest(eventBody(customer)));
    await app.settle();

    expect(response.status).toBe(500);
    expect(app.logs).toMatchObject([{ level: 'error', event: 'webhook_not_saved' }]);
    expect(stripe.requests).toEqual([]);
  });
});

describe('races', () => {
  it('a change in Stripe between fetch and save wins', async () => {
    setStripeStatus('active');
    const app = new TestApp(stripe);
    stripe.intercept = async (_request, answer) => {
      const stale = answer();
      stripe.intercept = (_next, answerNext) => answerNext();
      setStripeStatus('canceled');
      await deliver(app);
      return stale;
    };

    await deliver(app);
    await app.settle();

    expect(app.outcomes('sync_finished')).toEqual(['changed', 'changed']);
    expect(await savedStatuses()).toEqual({ [subscriptionId]: 'canceled' });
    expect(await job()).toMatchObject({ due: false });
  });

  it('a worker that stalls past its lease cannot overwrite newer state', async () => {
    setStripeStatus('active');
    const stalled = gate();
    const fetched = gate();
    const slow = new TestApp(stripe, { leaseSeconds: 1, requestTimeoutMs: 10_000 });
    const healthy = new TestApp(stripe);
    stripe.intercept = async (_request, answer) => {
      const stale = answer();
      stripe.intercept = (_next, answerNext) => answerNext();
      fetched.open();
      await stalled.opened;
      return stale;
    };

    await deliver(slow);
    await fetched.opened;
    setStripeStatus('canceled');
    await sleep(1_100);
    healthy.triggerSweep();
    await healthy.settle();
    stalled.open();
    await slow.settle();

    expect(slow.outcomes('sync_finished')).toEqual(['lease_lost']);
    expect(await savedStatuses()).toEqual({ [subscriptionId]: 'canceled' });
  });

  it('a job whose worker died is picked up once the lease ends', async () => {
    setStripeStatus('active');
    const app = new TestApp(stripe);
    await service.rpc('request_sync', { p_customer: customer, p_reason: 'webhook' }).throwOnError();
    const died = createSyncStore(service, 1);
    expect(await died.claimJobs({ limit: 1, customerId: customer })).toHaveLength(1);

    app.triggerSweep();
    await app.settle();
    expect(await savedStatuses()).toEqual({});

    await sleep(1_100);
    app.triggerSweep();
    await app.settle();
    expect(await savedStatuses()).toEqual({ [subscriptionId]: 'active' });
  });
});

describe('Stripe failures', () => {
  it.each<[string, () => Response | Promise<Response>, string]>([
    ['hangs', () => new Promise<never>(() => undefined), 'stripe_unreachable'],
    ['limits the rate', () => stripeError(429, 'invalid_request_error'), 'stripe_rate_limited'],
    ['fails on page 2', () => stripeError(500), 'stripe_unavailable'],
  ])('when Stripe %s, nothing is written and the job retries', async (name, fail, code) => {
    const second = `sub_${randomUUID()}`;
    const app = new TestApp(stripe);
    setStripeStatus('active');
    stripe.putSubscription({ id: second, customer, status: 'active' });
    await deliver(app);
    await app.settle();
    const before = { [subscriptionId]: 'active', [second]: 'active' };
    expect(await savedStatuses()).toEqual(before);

    setStripeStatus('canceled');
    stripe.pageSize = 1;
    const failingPage = name === 'fails on page 2' ? 2 : 1;
    stripe.intercept = ({ page }, answer) => (page === failingPage ? fail() : answer());
    await deliver(app);
    await app.settle();

    expect(await savedStatuses()).toEqual(before);
    expect(await job()).toEqual({ due: true, attempts: 1, last_error: code, leased: false });

    stripe.intercept = (_request, answer) => answer();
    await skipBackoff();
    app.triggerSweep();
    await app.settle();
    expect(await savedStatuses()).toEqual({ ...before, [subscriptionId]: 'canceled' });
    expect(await job()).toMatchObject({ due: false, last_error: null });
  });

  it('alerts when a job stops after eight attempts, and a new event restarts it', async () => {
    setStripeStatus('active');
    const app = new TestApp(stripe);
    stripe.intercept = () => stripeError(503);
    await deliver(app);
    await app.settle();
    for (let attempt = 2; attempt <= 9; attempt += 1) {
      await skipBackoff();
      app.triggerSweep();
      await app.settle();
    }

    const mine = app.logs.filter((line) => line.customer_id === customer);
    expect(stripe.requests).toHaveLength(8);
    expect(mine.filter((line) => line.event === 'sync_stopped')).toMatchObject([
      { level: 'error', code: 'stripe_unavailable' },
    ]);

    stripe.intercept = (_request, answer) => answer();
    await deliver(app);
    await app.settle();
    expect(await savedStatuses()).toEqual({ [subscriptionId]: 'active' });
  });
});

describe('sync trigger', () => {
  it.each(['', 'Bearer ', `Bearer ${SYNC_SECRET}x`, SYNC_SECRET, `Bearer ${'y'.repeat(32)}`])(
    'refuses the authorization header %j',
    async (authorization) => {
      setStripeStatus('active');
      const app = new TestApp(stripe);
      await service
        .rpc('request_sync', { p_customer: customer, p_reason: 'webhook' })
        .throwOnError();

      expect(app.triggerSweep(authorization).status).toBe(401);
      await app.settle();
      expect(await savedStatuses()).toEqual({});
    },
  );
});
