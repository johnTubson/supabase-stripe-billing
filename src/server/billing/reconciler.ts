import type { Logger } from '@/server/logging/logger';
import type { StripeGateway } from '@/server/stripe/gateway';

import { describeError } from './describe-error';
import type { SyncStore } from './sync-store';

/** Long enough for a slow webhook to arrive first, which is not a lost one. */
export const WEBHOOK_GRACE_SECONDS = 120;

interface ReconcilerDeps {
  readonly stripe: Pick<StripeGateway, 'listAllSubscriptions'>;
  readonly store: Pick<SyncStore, 'queueDifferences'>;
  readonly log: Logger;
  readonly graceSeconds?: number;
}

/** Only finds and queues differences. The sync worker does every write. */
export async function reconcile({
  stripe,
  store,
  log,
  graceSeconds = WEBHOOK_GRACE_SECONDS,
}: ReconcilerDeps): Promise<void> {
  const startedAt = performance.now();
  try {
    const listed = await stripe.listAllSubscriptions();
    const queued = await store.queueDifferences(listed, graceSeconds);
    log('info', 'reconcile_finished', {
      subscriptions: listed.length,
      queued,
      duration_ms: Math.round(performance.now() - startedAt),
    });
  } catch (error) {
    log('error', 'reconcile_failed', { ...describeError(error) });
  }
}
