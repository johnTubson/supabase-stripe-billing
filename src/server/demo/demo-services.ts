import type { RateLimiter } from '@/server/billing/rate-limiter';
import { createSyncStore, type SyncStore } from '@/server/billing/sync-store';
import { createSyncWorker, type SyncWorker } from '@/server/billing/sync-worker';
import type { ServiceClient } from '@/server/db/service-client';
import { jsonLogger, type Logger } from '@/server/logging/logger';
import type { StripeGateway } from '@/server/stripe/gateway';
import { signEvent } from '@/server/stripe/sign-event';

import { cleanUpDemo } from './cleanup';
import { createDemoStore, type DemoStore } from './demo-store';
import { dropWebhooks } from './drop-webhooks';
import { createLab, type Lab } from './lab';
import { createTimeline } from './timeline';

export interface DemoServices {
  readonly demo: DemoStore;
  readonly lab: Lab;
  /** Used in place of the normal ones, so real traffic shows up in the lab. */
  readonly store: SyncStore;
  readonly worker: SyncWorker;
  readonly log: Logger;
  readonly cleanUp: () => Promise<void>;
}

export function createDemoServices(
  client: ServiceClient,
  stripe: StripeGateway,
  limiter: RateLimiter,
  webhookSecret: string,
  defer: (work: () => Promise<void>) => void,
): DemoServices {
  const demo = createDemoStore(client);
  const timeline = createTimeline(jsonLogger, demo, defer);
  const { log } = timeline;
  const flush = (): Promise<void> => timeline.flush();
  const createStore = (leaseSeconds?: number): SyncStore =>
    dropWebhooks(createSyncStore(client, leaseSeconds), demo, log);
  const store = createStore();
  const worker = createSyncWorker({ store, stripe, log });
  const sign = (body: string): string => signEvent(body, webhookSecret);
  const lab = createLab({ demo, stripe, store, createStore, worker, limiter, log, flush, sign });
  const cleanUp = (): Promise<void> => cleanUpDemo({ demo, stripe, log });
  return { demo, lab, store, worker, log, cleanUp };
}
