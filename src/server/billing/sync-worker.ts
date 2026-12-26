import type { LogFields, Logger } from '@/server/logging/logger';
import type { StripeGateway } from '@/server/stripe/gateway';

import { describeError } from './describe-error';
import { isLive } from './live-subscription';
import type { ClaimRequest, SyncJob, SyncStore } from './sync-store';

const SWEEP_BATCH_SIZE = 10;

/**
 * No new batch starts after this. A batch can take 45 seconds at worst (30 of Stripe budget, 10 for
 * the last request, 5 to save), and the routes that run it are allowed 60.
 */
const CLAIM_WINDOW_MS = 5_000;

export interface SyncWorker {
  /** `eventId` ties the log lines to the webhook that asked for the sync, if one did. */
  syncCustomer(customerId: string, eventId: string | null): Promise<void>;
  /** Picks up retries, expired leases and anything whose first run never started. */
  sweep(): Promise<void>;
}

interface SyncWorkerDeps {
  readonly store: SyncStore;
  readonly stripe: Pick<StripeGateway, 'fetchSubscriptions'>;
  readonly log: Logger;
}

export function createSyncWorker({ store, stripe, log }: SyncWorkerDeps): SyncWorker {
  async function recordFailure(job: SyncJob, error: unknown, context: LogFields): Promise<void> {
    const { code, detail } = describeError(error);
    const fields = { ...context, code, detail };
    try {
      const outcome = await store.failJob(job, code);
      if (outcome === 'stopped') log('error', 'sync_stopped', fields);
      else log('warn', 'sync_failed', { ...fields, outcome });
    } catch (storeError) {
      // The lease runs out on its own, and then the sweep retries the job.
      const storeCode = describeError(storeError).code;
      log('error', 'sync_failure_not_saved', { ...fields, store_code: storeCode });
    }
  }

  async function run(job: SyncJob, trigger: LogFields): Promise<void> {
    const startedAt = performance.now();
    const context = (): LogFields => ({
      ...trigger,
      customer_id: job.customerId,
      duration_ms: Math.round(performance.now() - startedAt),
    });
    try {
      const subscriptions = await stripe.fetchSubscriptions(job.customerId);
      const outcome = await store.applySnapshot(job, subscriptions);
      const live = subscriptions.filter(isLive).length;
      if (live > 1) log('error', 'multiple_live_subscriptions', { ...context(), live });
      log(outcome === 'lease_lost' ? 'warn' : 'info', 'sync_finished', { ...context(), outcome });
    } catch (error) {
      await recordFailure(job, error, context());
    }
  }

  /** Claims again after each batch, because an event that lands mid-sync leaves its job due. */
  async function drain(request: ClaimRequest, trigger: LogFields): Promise<void> {
    const lastClaimAt = Date.now() + CLAIM_WINDOW_MS;
    try {
      do {
        const jobs = await store.claimJobs(request);
        if (jobs.length === 0) return;
        await Promise.all(jobs.map((job) => run(job, trigger)));
      } while (Date.now() < lastClaimAt);
    } catch (error) {
      log('error', 'sync_claim_failed', { ...trigger, code: describeError(error).code });
    }
  }

  return {
    syncCustomer: (customerId, eventId) => drain({ limit: 1, customerId }, { event_id: eventId }),
    sweep: () => drain({ limit: SWEEP_BATCH_SIZE }, { event_id: null }),
  };
}
