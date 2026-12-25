import { after } from 'next/server';

import { getBillingServices } from '@/server/billing/billing-services';
import { handleSyncTrigger } from '@/server/billing/sync-trigger';
import { getServerEnv } from '@/server/config/server-env';

export const maxDuration = 60;

export function POST(request: Request): Response {
  const { worker } = getBillingServices();
  return handleSyncTrigger(request, { secret: getServerEnv().SYNC_SECRET, worker, defer: after });
}
