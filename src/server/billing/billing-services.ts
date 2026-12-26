import 'server-only';

import { getUserId } from '@/server/auth/session';
import { getServerEnv } from '@/server/config/server-env';
import { createServiceClient } from '@/server/db/service-client';
import { jsonLogger, type Logger } from '@/server/logging/logger';
import type { StripeGateway } from '@/server/stripe/gateway';
import { createStripeGateway } from '@/server/stripe/stripe-gateway';

import { createBillingStore } from './billing-store';
import { createCheckout, type Checkout } from './checkout';
import { createSyncStore, type SyncStore } from './sync-store';
import { createSyncWorker, type SyncWorker } from './sync-worker';

interface BillingServices {
  readonly stripe: StripeGateway;
  readonly store: SyncStore;
  readonly worker: SyncWorker;
  readonly checkout: Checkout;
  readonly log: Logger;
  readonly getUserId: () => Promise<string | null>;
  readonly appUrl: string;
  /** For the scheduled routes. */
  readonly secret: string;
}

let cached: BillingServices | undefined;

function createBillingServices(): BillingServices {
  const env = getServerEnv();
  const stripe = createStripeGateway({
    secretKey: env.STRIPE_SECRET_KEY,
    webhookSecret: env.STRIPE_WEBHOOK_SECRET,
  });
  const client = createServiceClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SECRET_KEY);
  const store = createSyncStore(client);
  const log = jsonLogger;
  const appUrl = env.APP_URL;
  return {
    stripe,
    store,
    log,
    getUserId,
    appUrl,
    secret: env.SYNC_SECRET,
    worker: createSyncWorker({ store, stripe, log }),
    checkout: createCheckout({ stripe, sync: store, appUrl, billing: createBillingStore(client) }),
  };
}

export function getBillingServices(): BillingServices {
  cached ??= createBillingServices();
  return cached;
}
