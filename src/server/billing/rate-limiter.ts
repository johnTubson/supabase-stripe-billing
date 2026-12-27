import type { ServiceClient } from '@/server/db/service-client';

import { SyncStoreError } from './sync-store';

const WINDOW_SECONDS = 600;

/** Uses per team and window. Far above what a person needs, far below what would strain Stripe. */
const LIMITS = { billing: 20, lab: 40 } as const;

export interface RateLimiter {
  /** Counts one use. Check that the user may act for the team first. */
  allow(orgId: string, action: keyof typeof LIMITS): Promise<boolean>;
}

export function createRateLimiter(client: ServiceClient): RateLimiter {
  return {
    async allow(orgId, action) {
      const { data, error } = await client.rpc('use_rate_limit', {
        p_org: orgId,
        p_action: action,
        p_limit: LIMITS[action],
        p_window_seconds: WINDOW_SECONDS,
      });
      if (error) throw new SyncStoreError(error.code || 'unreachable');
      return data;
    },
  };
}
