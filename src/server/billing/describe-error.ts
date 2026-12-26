import { StripeGatewayError } from '@/server/stripe/gateway';

import { SyncStoreError } from './sync-store';

/** A code that is safe to log and store. Error messages are not: they can quote row values. */
export function describeError(error: unknown): { code: string; detail: string | null } {
  if (error instanceof StripeGatewayError) return { code: error.code, detail: error.detail };
  if (error instanceof SyncStoreError) return { code: `database_${error.code}`, detail: null };
  return { code: 'unexpected_error', detail: error instanceof Error ? error.name : null };
}
