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

/** All that is ever read from an event. Everything else comes from a fresh fetch. */
export interface StripeEventSignal {
  readonly id: string;
  readonly type: string;
  readonly customerId: string | null;
}

export interface StripeGateway {
  /** Throws InvalidWebhookError unless Stripe signed exactly this body. */
  readEvent(rawBody: string, signature: string): StripeEventSignal;
  /** Returns the complete list or throws StripeFetchError. Never a partial list. */
  fetchSubscriptions(customerId: string): Promise<readonly SubscriptionSnapshot[]>;
}

export class InvalidWebhookError extends Error {
  override readonly name = 'InvalidWebhookError';

  constructor(readonly reason: 'bad_signature' | 'bad_payload') {
    super(reason);
  }
}

export type StripeFetchErrorCode =
  | 'stripe_unreachable'
  | 'stripe_rate_limited'
  | 'stripe_unavailable'
  | 'stripe_request_rejected'
  | 'stripe_deadline_exceeded'
  | 'stripe_unexpected_response'
  | 'past_due_without_open_invoice';

export class StripeFetchError extends Error {
  override readonly name = 'StripeFetchError';

  /** `detail` is logged, so it must hold ids and field names only. */
  constructor(
    readonly code: StripeFetchErrorCode,
    readonly detail: string | null = null,
  ) {
    super(code);
  }
}
