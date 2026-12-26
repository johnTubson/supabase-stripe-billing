import type { ServiceClient } from '@/server/db/service-client';
import { INSUFFICIENT_PRIVILEGE } from '@/server/orgs/postgres-codes';

import { SyncStoreError } from './sync-store';

export interface BillingAccount {
  readonly customerId: string | null;
  readonly proPriceId: string | null;
}

export interface BillingStore {
  /** Null when the user is not an owner or admin of the team. */
  getAccount(orgId: string, userId: string): Promise<BillingAccount | null>;
  /** Returns the customer that is stored, which may be one that an earlier request saved. */
  saveCustomer(orgId: string, customerId: string): Promise<string>;
}

export function createBillingStore(client: ServiceClient): BillingStore {
  return {
    async getAccount(orgId, userId) {
      const { data, error } = await client
        .rpc('get_billing_account', { p_org: orgId, p_user: userId })
        .maybeSingle();
      if (error?.code === INSUFFICIENT_PRIVILEGE) return null;
      if (error || data === null) throw new SyncStoreError(error?.code || 'unreachable');
      return { customerId: data.stripe_customer_id, proPriceId: data.pro_price_id };
    },

    async saveCustomer(orgId, customerId) {
      const { data, error } = await client.rpc('save_billing_customer', {
        p_org: orgId,
        p_customer: customerId,
      });
      if (error) throw new SyncStoreError(error.code || 'unreachable');
      return data;
    },
  };
}
