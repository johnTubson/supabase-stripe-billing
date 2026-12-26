import { z } from 'zod';

import type { ServiceClient } from '@/server/db/service-client';
import type {
  ListedSubscription,
  StripeEventSignal,
  SubscriptionSnapshot,
} from '@/server/stripe/gateway';

const ingestOutcome = z.enum(['queued', 'duplicate', 'ignored']);
const applyOutcome = z.enum(['changed', 'unchanged', 'lease_lost']);
const failOutcome = z.enum(['retrying', 'stopped', 'lease_lost']);

export type IngestOutcome = z.infer<typeof ingestOutcome>;
export type ApplyOutcome = z.infer<typeof applyOutcome>;
export type FailOutcome = z.infer<typeof failOutcome>;

export interface SyncJob {
  readonly customerId: string;
  readonly leaseToken: string;
}

export type SyncReason = 'webhook' | 'checkout_return' | 'reconcile';

export interface ClaimRequest {
  readonly limit: number;
  readonly customerId?: string;
}

/** The rules live in the SQL functions. This only carries values in and out of them. */
export interface SyncStore {
  ingestEvent(event: StripeEventSignal): Promise<IngestOutcome>;
  claimJobs(request: ClaimRequest): Promise<readonly SyncJob[]>;
  applySnapshot(
    job: SyncJob,
    subscriptions: readonly SubscriptionSnapshot[],
  ): Promise<ApplyOutcome>;
  failJob(job: SyncJob, errorCode: string): Promise<FailOutcome>;
  requestSync(customerId: string, reason: SyncReason): Promise<void>;
  /** Queues every customer whose saved subscriptions differ, and returns how many. */
  queueDifferences(listed: readonly ListedSubscription[], delaySeconds: number): Promise<number>;
}

export class SyncStoreError extends Error {
  override readonly name = 'SyncStoreError';

  /** Keeps the code only, because Postgres messages can quote row values. */
  constructor(readonly code: string) {
    super(`Sync store failed: ${code}`);
  }
}

function unwrap<T>(result: { data: T; error: null } | { data: null; error: { code: string } }): T {
  if (result.error) throw new SyncStoreError(result.error.code || 'unreachable');
  return result.data;
}

interface SubscriptionRow {
  [column: string]: string | boolean | null;
}

function toRow(subscription: SubscriptionSnapshot): SubscriptionRow {
  return {
    id: subscription.id,
    status: subscription.status,
    price_id: subscription.priceId,
    cancel_at_period_end: subscription.cancelAtPeriodEnd,
    current_period_end: subscription.currentPeriodEnd.toISOString(),
    past_due_since: subscription.pastDueSince?.toISOString() ?? null,
  };
}

/** Must outlast the Stripe fetch budget plus one request and one write. */
const LEASE_SECONDS = 60;

export function createSyncStore(client: ServiceClient, leaseSeconds = LEASE_SECONDS): SyncStore {
  return {
    async ingestEvent({ id, type, customerId }) {
      const result = await client.rpc('ingest_stripe_event', {
        p_id: id,
        p_type: type,
        ...(customerId !== null && { p_customer: customerId }),
      });
      return ingestOutcome.parse(unwrap(result));
    },

    async claimJobs({ limit, customerId }) {
      const result = await client.rpc('claim_sync_jobs', {
        p_limit: limit,
        p_lease_seconds: leaseSeconds,
        ...(customerId !== undefined && { p_customer: customerId }),
      });
      return unwrap(result).map((row) => ({
        customerId: row.stripe_customer_id,
        leaseToken: row.lease_token,
      }));
    },

    async applySnapshot({ customerId, leaseToken }, subscriptions) {
      const result = await client.rpc('apply_customer_snapshot', {
        p_customer: customerId,
        p_lease_token: leaseToken,
        p_subscriptions: subscriptions.map(toRow),
      });
      return applyOutcome.parse(unwrap(result));
    },

    async failJob({ customerId, leaseToken }, errorCode) {
      const result = await client.rpc('fail_sync_job', {
        p_customer: customerId,
        p_lease_token: leaseToken,
        p_error_code: errorCode,
      });
      return failOutcome.parse(unwrap(result));
    },

    async requestSync(customerId, reason) {
      unwrap(await client.rpc('request_sync', { p_customer: customerId, p_reason: reason }));
    },

    async queueDifferences(listed, delaySeconds) {
      const result = await client.rpc('queue_differences', {
        p_subscriptions: listed.map(({ id, customerId, subscription }) => ({
          ...(subscription ? toRow(subscription) : { id }),
          customer: customerId,
        })),
        p_delay_seconds: delaySeconds,
      });
      return unwrap(result);
    },
  };
}
