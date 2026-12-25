import 'server-only';

import { getServerEnv } from '@/server/config/server-env';
import { createServiceClient } from '@/server/db/service-client';
import { jsonLogger, type Logger } from '@/server/logging/logger';
import type { StripeGateway } from '@/server/stripe/gateway';
import { createStripeGateway } from '@/server/stripe/stripe-gateway';

import { createSyncStore, type SyncStore } from './sync-store';
import { createSyncWorker, type SyncWorker } from './sync-worker';

interface BillingServices {
  readonly stripe: StripeGateway;
  readonly store: SyncStore;
  readonly worker: SyncWorker;
  readonly log: Logger;
}

let cached: BillingServices | undefined;

function createBillingServices(): BillingServices {
  const env = getServerEnv();
  const stripe = createStripeGateway({
    secretKey: env.STRIPE_SECRET_KEY,
    webhookSecret: env.STRIPE_WEBHOOK_SECRET,
  });
  const store = createSyncStore(
    createServiceClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SECRET_KEY),
  );
  const log = jsonLogger;
  return { stripe, store, log, worker: createSyncWorker({ store, stripe, log }) };
}

export function getBillingServices(): BillingServices {
  cached ??= createBillingServices();
  return cached;
}
