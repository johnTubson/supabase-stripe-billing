import { after } from 'next/server';

import { getBillingServices } from '@/server/billing/billing-services';
import { handleCronRequest } from '@/server/billing/cron-request';
import { reconcile } from '@/server/billing/reconciler';

export const maxDuration = 60;

export async function POST(request: Request): Promise<Response> {
  const services = await getBillingServices();
  return handleCronRequest(request, {
    secret: services.secret,
    run: () => reconcile(services),
    defer: after,
  });
}
