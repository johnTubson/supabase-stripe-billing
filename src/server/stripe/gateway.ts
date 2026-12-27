import type { Enums } from '@/server/db/database.types';

export type SubscriptionStatus = Enums<'subscription_status'>;

export interface SubscriptionSnapshot {
  readonly id: string;
  readonly status: SubscriptionStatus;
  readonly priceId: string;
  readonly cancelAtPeriodEnd: boolean;
  readonly currentPeriodEnd: Date;
  readonly pastDueSince: Date | null;
}

/** One row of the whole account's list. `subscription` is null when it could not be read. */
export interface ListedSubscription {
  readonly id: string;
  readonly customerId: string;
  readonly subscription: SubscriptionSnapshot | null;
}

export interface CheckoutRequest {
  readonly orgId: string;
  readonly customerId: string;
  readonly priceId: string;
  readonly successUrl: string;
  readonly cancelUrl: string;
}

/** All that is ever read from an event. Everything else comes from a fresh fetch. */
export interface StripeEventSignal {
  readonly id: string;
  readonly type: string;
  readonly customerId: string | null;
}

export interface StripeGateway {
  /** Throws InvalidWebhookError unless Stripe signed exactly this body. */
  readEvent(rawBody: string, signature: string): StripeEventSignal;
  /** Returns the complete list or throws StripeGatewayError. Never a partial list. */
  fetchSubscriptions(customerId: string): Promise<readonly SubscriptionSnapshot[]>;
  /** Every subscription in the account, except those of test-clock customers. Never partial. */
  listAllSubscriptions(): Promise<readonly ListedSubscription[]>;
  /** Safe to repeat: the same team always gets the same customer. */
  createCustomer(orgId: string): Promise<string>;
  createCheckoutUrl(request: CheckoutRequest): Promise<string>;
  createPortalUrl(customerId: string, returnUrl: string): Promise<string>;
  /** Ends the subscription now, not at the end of the period. */
  cancelSubscription(subscriptionId: string): Promise<void>;
  /** Cancels everything the customer has. Succeeds when the customer is already gone. */
  deleteCustomer(customerId: string): Promise<void>;
}

export class InvalidWebhookError extends Error {
  override readonly name = 'InvalidWebhookError';

  constructor(readonly reason: 'bad_signature' | 'bad_payload') {
    super(reason);
  }
}

export type StripeGatewayErrorCode =
  | 'stripe_unreachable'
  | 'stripe_rate_limited'
  | 'stripe_unavailable'
  | 'stripe_request_rejected'
  | 'stripe_deadline_exceeded'
  | 'stripe_unexpected_response'
  | 'past_due_without_open_invoice';

export class StripeGatewayError extends Error {
  override readonly name = 'StripeGatewayError';

  /** `detail` is logged, so it must hold ids and field names only. */
  constructor(
    readonly code: StripeGatewayErrorCode,
    readonly detail: string | null = null,
  ) {
    super(code);
  }
}
