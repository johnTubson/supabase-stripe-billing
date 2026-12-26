import type { SyncStore } from '@/server/billing/sync-store';
import type { Logger } from '@/server/logging/logger';

import type { DemoStore } from './demo-store';

/**
 * Loses events the way an outage would: nothing is saved. Stripe still gets a 200, because it would
 * send a refused event again and end the experiment early.
 */
export function dropWebhooks(
  store: SyncStore,
  demo: Pick<DemoStore, 'isWebhookDropped'>,
  log: Logger,
): SyncStore {
  return {
    ...store,
    async ingestEvent(event) {
      if (event.customerId !== null && (await demo.isWebhookDropped(event.customerId))) {
        log('warn', 'webhook_dropped', {
          event_id: event.id,
          event_type: event.type,
          customer_id: event.customerId,
        });
        return 'ignored';
      }
      return store.ingestEvent(event);
    },
  };
}
