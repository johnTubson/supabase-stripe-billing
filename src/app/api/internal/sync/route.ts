import { after } from 'next/server';

import { getBillingServices } from '@/server/billing/billing-services';
import { handleCronRequest } from '@/server/billing/cron-request';

export const maxDuration = 60;

export async function POST(request: Request): Promise<Response> {
  const { secret, worker } = await getBillingServices();
  return handleCronRequest(request, { secret, run: () => worker.sweep(), defer: after });
}
