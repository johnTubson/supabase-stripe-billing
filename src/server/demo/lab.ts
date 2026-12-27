import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

import type { BillingActor } from '@/server/billing/checkout';
import { isLive } from '@/server/billing/live-subscription';
import type { RateLimiter } from '@/server/billing/rate-limiter';
import { handleStripeWebhook } from '@/server/billing/stripe-webhook';
import type { SyncStore } from '@/server/billing/sync-store';
import { createSyncWorker, type SyncWorker } from '@/server/billing/sync-worker';
import type { Logger } from '@/server/logging/logger';
import {
  StripeGatewayError,
  type StripeGateway,
  type SubscriptionSnapshot,
} from '@/server/stripe/gateway';

import type { DemoStore, LabState } from './demo-store';
import type { LabExperiment } from './experiments';

export type LabOutcome = 'done' | 'forbidden' | 'no_customer' | 'not_subscribed' | 'too_many';

export interface LabView {
  readonly state: LabState;
  /** What Stripe says right now. Null when it could not be asked. */
  readonly stripe: readonly SubscriptionSnapshot[] | null;
}

export interface Lab {
  view(actor: BillingActor): Promise<LabView | null>;
  run(actor: BillingActor, experiment: LabExperiment): Promise<LabOutcome>;
}

const STALLED_LEASE_SECONDS = 1;

interface LabDeps {
  readonly demo: DemoStore;
  readonly stripe: StripeGateway;
  readonly store: SyncStore;
  readonly createStore: (leaseSeconds: number) => SyncStore;
  readonly worker: SyncWorker;
  readonly limiter: RateLimiter;
  readonly log: Logger;
  readonly flush: () => Promise<void>;
  readonly sign: (body: string) => string;
}

/** Breaks one team on purpose. Everything it runs is the code that serves real webhooks. */
export function createLab(deps: LabDeps): Lab {
  const { demo, stripe, store, createStore, worker, limiter, log, flush, sign } = deps;

  async function dropAndCancel(orgId: string, customerId: string): Promise<LabOutcome> {
    const live = (await stripe.fetchSubscriptions(customerId)).filter(isLive);
    if (live.length === 0) return 'not_subscribed';
    await demo.setWebhookDrop(orgId, true);
    try {
      await Promise.all(live.map(({ id }) => stripe.cancelSubscription(id)));
    } catch (error) {
      await demo.setWebhookDrop(orgId, false);
      throw error;
    }
    return 'done';
  }

  async function sendThree(customerId: string): Promise<LabOutcome> {
    const body = JSON.stringify({
      id: `evt_lab_${randomUUID()}`,
      object: 'event',
      type: 'customer.subscription.updated',
      data: { object: { object: 'subscription', customer: customerId } },
    });
    const headers = { 'stripe-signature': sign(body) };
    const syncs: Promise<void>[] = [];
    const defer = (work: () => Promise<void>): void => {
      syncs.push(work());
    };
    await Promise.all(
      Array.from({ length: 3 }, () =>
        handleStripeWebhook(new Request('http://lab.internal', { method: 'POST', headers, body }), {
          stripe,
          store,
          worker,
          log,
          defer,
        }),
      ),
    );
    await Promise.all(syncs);
    return 'done';
  }

  async function stallWorker(customerId: string): Promise<LabOutcome> {
    const fetched = Promise.withResolvers<void>();
    const resumed = Promise.withResolvers<void>();
    const stalling = createSyncWorker({
      store: createStore(STALLED_LEASE_SECONDS),
      log,
      stripe: {
        async fetchSubscriptions(id) {
          const subscriptions = await stripe.fetchSubscriptions(id);
          fetched.resolve();
          await resumed.promise;
          return subscriptions;
        },
      },
    });
    await store.requestSync(customerId, 'checkout_return');
    const stalled = stalling.syncCustomer(customerId, null);
    try {
      // The second one wins when another worker already took the job, so nothing is left to stall.
      await Promise.race([fetched.promise, stalled]);
      await sleep(STALLED_LEASE_SECONDS * 1000 + 200);
      await worker.syncCustomer(customerId, null);
    } finally {
      resumed.resolve();
      await stalled;
    }
    return 'done';
  }

  /** The hourly reconciler lists the whole account. This queues the same repair for one team. */
  async function reconcileTeam(orgId: string, customerId: string): Promise<LabOutcome> {
    await demo.setWebhookDrop(orgId, false);
    await store.requestSync(customerId, 'reconcile');
    await worker.syncCustomer(customerId, null);
    return 'done';
  }

  return {
    async view({ orgId, userId }) {
      const state = await demo.getLab(orgId, userId);
      if (state === null) return null;
      if (state.customerId === null) return { state, stripe: [] };
      try {
        return { state, stripe: await stripe.fetchSubscriptions(state.customerId) };
      } catch (error) {
        if (error instanceof StripeGatewayError) return { state, stripe: null };
        throw error;
      }
    },

    async run({ orgId, userId }, experiment) {
      const state = await demo.getLab(orgId, userId);
      if (state === null) return 'forbidden';
      const { customerId } = state;
      if (customerId === null) return 'no_customer';
      if (!(await limiter.allow(orgId, 'lab'))) return 'too_many';
      try {
        switch (experiment) {
          case 'drop_and_cancel':
            return await dropAndCancel(orgId, customerId);
          case 'send_three':
            return await sendThree(customerId);
          case 'stall_worker':
            return await stallWorker(customerId);
          case 'reconcile':
            return await reconcileTeam(orgId, customerId);
          default:
            return experiment satisfies never;
        }
      } finally {
        await flush();
      }
    },
  };
}
