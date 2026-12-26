import { z } from 'zod';

import { SyncStoreError } from '@/server/billing/sync-store';
import type { ServiceClient } from '@/server/db/service-client';
import type { LogFields } from '@/server/logging/logger';

const subscriptionsSchema = z.array(z.object({ id: z.string(), status: z.string() }));

const labSchema = z.object({
  customerId: z.string().nullable(),
  droppingUntil: z.coerce.date().nullable(),
  rivalOrgId: z.uuid(),
  rivalProjectCount: z.int(),
  subscriptions: subscriptionsSchema,
  events: z.array(
    z.object({
      id: z.int(),
      kind: z.string(),
      fields: z.record(z.string(), z.union([z.string(), z.number(), z.null()])),
      at: z.coerce.date(),
    }),
  ),
  repairs: z.array(
    z.object({
      id: z.int(),
      before: subscriptionsSchema,
      after: subscriptionsSchema,
      at: z.coerce.date(),
    }),
  ),
});

export type LabState = z.infer<typeof labSchema>;

export interface LabEvent {
  readonly customerId: string;
  readonly kind: string;
  readonly fields: LogFields;
  readonly at: Date;
}

export interface DemoStore {
  /** Creates the visitor's teams once, and returns the one to open first. */
  start(userId: string): Promise<string>;
  /** Null when the user does not manage a demo team with this id. */
  getLab(orgId: string, userId: string): Promise<LabState | null>;
  setWebhookDrop(orgId: string, dropping: boolean): Promise<void>;
  isWebhookDropped(customerId: string): Promise<boolean>;
  recordEvents(events: readonly LabEvent[]): Promise<void>;
}

export function createDemoStore(client: ServiceClient): DemoStore {
  const check = ({ error }: { error: { code: string } | null }): void => {
    if (error) throw new SyncStoreError(error.code || 'unreachable');
  };
  return {
    async start(userId) {
      const result = await client.rpc('start_demo', { p_user: userId });
      check(result);
      return z.uuid().parse(result.data);
    },
    async getLab(orgId, userId) {
      const result = await client.rpc('get_lab', { p_org: orgId, p_user: userId });
      check(result);
      return labSchema.nullable().parse(result.data);
    },
    async setWebhookDrop(orgId, dropping) {
      check(await client.rpc('set_webhook_drop', { p_org: orgId, p_dropping: dropping }));
    },
    async isWebhookDropped(customerId) {
      const result = await client.rpc('is_webhook_dropped', { p_customer: customerId });
      check(result);
      return z.boolean().parse(result.data);
    },
    async recordEvents(events) {
      const lines = events.map(({ customerId, kind, fields, at }) => ({
        customer: customerId,
        kind,
        fields: { ...fields },
        at: at.toISOString(),
      }));
      check(await client.rpc('record_lab_events', { p_events: lines }));
    },
  };
}
