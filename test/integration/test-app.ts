import { handleCheckoutReturn, handleHostedPageRequest } from '@/server/billing/billing-requests';
import { createBillingStore } from '@/server/billing/billing-store';
import { createCheckout, type BillingActor, type Checkout } from '@/server/billing/checkout';
import { handleCronRequest } from '@/server/billing/cron-request';
import { createRateLimiter } from '@/server/billing/rate-limiter';
import { reconcile } from '@/server/billing/reconciler';
import { handleStripeWebhook } from '@/server/billing/stripe-webhook';
import { createSyncStore, type SyncStore } from '@/server/billing/sync-store';
import { createSyncWorker, type SyncWorker } from '@/server/billing/sync-worker';
import { createServiceClient } from '@/server/db/service-client';
import type { LogFields, LogLevel } from '@/server/logging/logger';
import type { StripeGateway } from '@/server/stripe/gateway';
import { createStripeGateway } from '@/server/stripe/stripe-gateway';

import { WEBHOOK_SECRET, type FakeStripe } from '../support/fake-stripe';
import { env } from './supabase';

export const APP_URL = 'https://app.example.com';
export const SYNC_SECRET = 'x'.repeat(32);

/** One running copy of the app. Several can share a Stripe and the database, as in production. */
export class TestApp {
  readonly logs: (LogFields & { level: LogLevel; event: string })[] = [];
  private readonly background: Promise<void>[] = [];
  private readonly stripe: StripeGateway;
  private readonly store: SyncStore;
  private readonly worker: SyncWorker;
  private readonly checkout: Checkout;

  constructor(
    fake: FakeStripe,
    { leaseSeconds = 60, requestTimeoutMs = 250, supabaseUrl = env.NEXT_PUBLIC_SUPABASE_URL } = {},
  ) {
    this.stripe = createStripeGateway({
      secretKey: 'sk_test_example',
      webhookSecret: WEBHOOK_SECRET,
      requestTimeoutMs,
      fetch: fake.fetch,
    });
    const client = createServiceClient(supabaseUrl, env.SUPABASE_SECRET_KEY);
    this.store = createSyncStore(client, leaseSeconds);
    this.checkout = createCheckout({
      stripe: this.stripe,
      billing: createBillingStore(client),
      sync: this.store,
      limiter: createRateLimiter(client),
      appUrl: APP_URL,
    });
    this.worker = createSyncWorker({ store: this.store, stripe: this.stripe, log: this.log });
  }

  private readonly log = (level: LogLevel, event: string, fields: LogFields = {}): void => {
    this.logs.push({ ...fields, level, event });
  };

  private readonly defer = (work: () => Promise<void>): void => {
    this.background.push(work());
  };

  receive(request: Request): Promise<Response> {
    const { stripe, store, worker, log, defer } = this;
    return handleStripeWebhook(request, { stripe, store, worker, log, defer });
  }

  triggerSweep(authorization = `Bearer ${SYNC_SECRET}`): Response {
    const request = new Request('http://localhost/api/internal/sync', {
      method: 'POST',
      headers: { authorization },
    });
    return handleCronRequest(request, {
      secret: SYNC_SECRET,
      run: () => this.worker.sweep(),
      defer: this.defer,
    });
  }

  subscribe(userId: string | null, orgId: unknown): Promise<Response> {
    return this.openHostedPage(userId, orgId, (actor) => this.checkout.start(actor));
  }

  openPortal(userId: string | null, orgId: unknown): Promise<Response> {
    return this.openHostedPage(userId, orgId, (actor) => this.checkout.openPortal(actor));
  }

  private openHostedPage(
    userId: string | null,
    orgId: unknown,
    createUrl: (actor: BillingActor) => Promise<string>,
  ): Promise<Response> {
    const request = new Request(`${APP_URL}/api/billing`, {
      method: 'POST',
      body: JSON.stringify({ orgId }),
    });
    const getUserId = (): Promise<string | null> => Promise.resolve(userId);
    return handleHostedPageRequest(request, createUrl, { getUserId, log: this.log });
  }

  returnFromCheckout(userId: string | null, orgId: string): Promise<Response> {
    const { log, checkout, worker, defer } = this;
    return handleCheckoutReturn(new Request(`${APP_URL}/api/billing/return?org=${orgId}`), {
      getUserId: () => Promise.resolve(userId),
      log,
      checkout,
      worker,
      appUrl: APP_URL,
      defer,
    });
  }

  reconcile(graceSeconds = 0): Promise<void> {
    const { stripe, store, log } = this;
    return reconcile({ stripe, store, log, graceSeconds });
  }

  async sweep(): Promise<void> {
    await this.worker.sweep();
  }

  async settle(): Promise<void> {
    while (this.background.length > 0) await Promise.all(this.background.splice(0));
  }

  outcomes(event: string): unknown[] {
    return this.logs.filter((line) => line.event === event).map((line) => line.outcome);
  }
}
