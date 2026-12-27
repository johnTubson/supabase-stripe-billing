import type { StripeGateway } from '@/server/stripe/gateway';

import type { BillingAccount, BillingStore } from './billing-store';
import { isLive } from './live-subscription';
import type { RateLimiter } from './rate-limiter';
import type { SyncStore } from './sync-store';

export type BillingRefusalReason =
  | 'forbidden'
  | 'already_subscribed'
  | 'no_billing_account'
  | 'plan_not_for_sale'
  | 'too_many_requests';

export class BillingRefusal extends Error {
  override readonly name = 'BillingRefusal';

  constructor(readonly reason: BillingRefusalReason) {
    super(reason);
  }
}

/** `userId` must come from a verified session. */
export interface BillingActor {
  readonly orgId: string;
  readonly userId: string;
}

export interface Checkout {
  /** Returns the Stripe page where the team pays. */
  start(actor: BillingActor): Promise<string>;
  /** Returns the Stripe page for changing the card or cancelling. */
  openPortal(actor: BillingActor): Promise<string>;
  /** Asks for a sync after the visitor comes back, and returns the customer to sync. */
  returned(actor: BillingActor): Promise<string>;
}

interface CheckoutDeps {
  readonly stripe: Pick<
    StripeGateway,
    'createCustomer' | 'createCheckoutUrl' | 'createPortalUrl' | 'fetchSubscriptions'
  >;
  readonly billing: BillingStore;
  readonly sync: Pick<SyncStore, 'requestSync'>;
  readonly limiter: RateLimiter;
  readonly appUrl: string;
}

export function createCheckout({ stripe, billing, sync, limiter, appUrl }: CheckoutDeps): Checkout {
  const billingPageFor = (orgId: string): string => new URL(`/app/${orgId}/billing`, appUrl).href;

  async function accountFor({ orgId, userId }: BillingActor): Promise<BillingAccount> {
    const account = await billing.getAccount(orgId, userId);
    if (account === null) throw new BillingRefusal('forbidden');
    return account;
  }

  async function existingCustomerFor(actor: BillingActor): Promise<string> {
    const { customerId } = await accountFor(actor);
    if (customerId === null) throw new BillingRefusal('no_billing_account');
    return customerId;
  }

  async function refuseTooMany(orgId: string): Promise<void> {
    if (!(await limiter.allow(orgId, 'billing'))) throw new BillingRefusal('too_many_requests');
  }

  /** Asks Stripe, not the database: a lost webhook must not let a team pay twice. */
  async function refuseSecondSubscription(customerId: string): Promise<void> {
    const subscriptions = await stripe.fetchSubscriptions(customerId);
    if (!subscriptions.some(isLive)) return;
    await sync.requestSync(customerId, 'checkout_return');
    throw new BillingRefusal('already_subscribed');
  }

  return {
    async start(actor) {
      const { orgId } = actor;
      const { customerId: existing, proPriceId } = await accountFor(actor);
      if (proPriceId === null) throw new BillingRefusal('plan_not_for_sale');
      await refuseTooMany(orgId);

      // Saved before anyone can pay, because events for unknown customers are ignored.
      const customerId =
        existing ?? (await billing.saveCustomer(orgId, await stripe.createCustomer(orgId)));
      if (existing !== null) await refuseSecondSubscription(existing);

      const successUrl = new URL('/api/billing/return', appUrl);
      successUrl.searchParams.set('org', orgId);
      return stripe.createCheckoutUrl({
        orgId,
        customerId,
        priceId: proPriceId,
        successUrl: successUrl.href,
        cancelUrl: billingPageFor(orgId),
      });
    },

    async openPortal(actor) {
      const customerId = await existingCustomerFor(actor);
      await refuseTooMany(actor.orgId);
      return stripe.createPortalUrl(customerId, billingPageFor(actor.orgId));
    },

    async returned(actor) {
      const customerId = await existingCustomerFor(actor);
      await sync.requestSync(customerId, 'checkout_return');
      return customerId;
    },
  };
}
