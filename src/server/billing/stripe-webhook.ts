import type { Logger } from '@/server/logging/logger';
import {
  InvalidWebhookError,
  type StripeEventSignal,
  type StripeGateway,
} from '@/server/stripe/gateway';

import { SyncStoreError, type SyncStore } from './sync-store';
import type { SyncWorker } from './sync-worker';

interface StripeWebhookDeps {
  readonly stripe: Pick<StripeGateway, 'readEvent'>;
  readonly store: Pick<SyncStore, 'ingestEvent'>;
  readonly worker: Pick<SyncWorker, 'syncCustomer'>;
  readonly log: Logger;
  /** Runs work after the response is sent. Losing it is safe: the sweep picks the job up. */
  readonly defer: (work: () => Promise<void>) => void;
}

export async function handleStripeWebhook(
  request: Request,
  { stripe, store, worker, log, defer }: StripeWebhookDeps,
): Promise<Response> {
  const startedAt = performance.now();
  const signature = request.headers.get('stripe-signature');
  if (signature === null) {
    log('warn', 'webhook_rejected', { reason: 'missing_signature' });
    return Response.json({ error: 'missing_signature' }, { status: 400 });
  }

  // The signature covers the exact bytes, so the body must not go through request.json().
  const rawBody = await request.text();
  let event: StripeEventSignal;
  try {
    event = stripe.readEvent(rawBody, signature);
  } catch (error) {
    if (!(error instanceof InvalidWebhookError)) throw error;
    log('warn', 'webhook_rejected', { reason: error.reason });
    return Response.json({ error: error.reason }, { status: 400 });
  }

  const { id, type, customerId } = event;
  const context = { event_id: id, event_type: type, customer_id: customerId };
  try {
    const outcome = await store.ingestEvent(event);
    if (outcome === 'queued' && customerId !== null) {
      defer(() => worker.syncCustomer(customerId, id));
    }
    const duration = Math.round(performance.now() - startedAt);
    log('info', 'webhook_received', { ...context, outcome, duration_ms: duration });
    return Response.json({ received: true });
  } catch (error) {
    const code = error instanceof SyncStoreError ? error.code : 'unexpected_error';
    log('error', 'webhook_not_saved', { ...context, code });
    // Anything but a 2xx makes Stripe send the event again.
    return Response.json({ error: 'not_saved' }, { status: 500 });
  }
}
