import type { SubscriptionSnapshot, SubscriptionStatus } from '@/server/stripe/gateway';

/**
 * Not the same as having access: an unpaid or paused subscription grants nothing, but it can come
 * back to life, so a second one next to it would charge the team twice.
 */
const LIVE = {
  active: true,
  trialing: true,
  past_due: true,
  unpaid: true,
  paused: true,
  incomplete: false,
  incomplete_expired: false,
  canceled: false,
} as const satisfies Record<SubscriptionStatus, boolean>;

export function isLive({ status }: Pick<SubscriptionSnapshot, 'status'>): boolean {
  return LIVE[status];
}
