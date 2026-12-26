import Stripe from 'stripe';

/** Signs a body the way Stripe does. For the failure lab, which replays an event to itself. */
export function signEvent(body: string, webhookSecret: string): string {
  return Stripe.webhooks.generateTestHeaderString({ payload: body, secret: webhookSecret });
}
