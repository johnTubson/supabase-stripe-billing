import { after } from 'next/server';

import { getBillingServices } from '@/server/billing/billing-services';
import { handleCronRequest } from '@/server/billing/cron-request';
import { reconcile } from '@/server/billing/reconciler';

export const maxDuration = 60;

export function POST(request: Request): Response {
  const services = getBillingServices();
  return handleCronRequest(request, {
    secret: services.secret,
    run: () => reconcile(services),
    defer: after,
  });
}
