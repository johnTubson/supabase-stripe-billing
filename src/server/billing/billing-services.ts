import 'server-only';

import { after } from 'next/server';

import { getUserId } from '@/server/auth/session';
import { getServerEnv } from '@/server/config/server-env';
import { createServiceClient } from '@/server/db/service-client';
import type { DemoServices } from '@/server/demo/demo-services';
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
  /** Null unless DEMO_MODE is on. */
  readonly demo: DemoServices | null;
}

let cached: Promise<BillingServices> | undefined;

async function createBillingServices(): Promise<BillingServices> {
  const env = getServerEnv();
  const stripe = createStripeGateway({
    secretKey: env.STRIPE_SECRET_KEY,
    webhookSecret: env.STRIPE_WEBHOOK_SECRET,
    ...(env.STRIPE_API_URL !== undefined && { apiUrl: env.STRIPE_API_URL }),
  });
  const client = createServiceClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SECRET_KEY);
  // Imported on demand so that a normal deployment never loads code that breaks things on purpose.
  const demo = env.DEMO_MODE
    ? (await import('@/server/demo/demo-services')).createDemoServices(
        client,
        stripe,
        env.STRIPE_WEBHOOK_SECRET,
        after,
      )
    : null;
  const log = demo?.log ?? jsonLogger;
  const store = demo?.store ?? createSyncStore(client);
  const appUrl = env.APP_URL;
  return {
    stripe,
    store,
    log,
    demo,
    getUserId,
    appUrl,
    secret: env.SYNC_SECRET,
    worker: demo?.worker ?? createSyncWorker({ store, stripe, log }),
    checkout: createCheckout({ stripe, sync: store, appUrl, billing: createBillingStore(client) }),
  };
}

export function getBillingServices(): Promise<BillingServices> {
  cached ??= createBillingServices();
  return cached;
}
