import { after } from 'next/server';

import { getBillingServices } from '@/server/billing/billing-services';
import { handleStripeWebhook } from '@/server/billing/stripe-webhook';

export const maxDuration = 60;

export async function POST(request: Request): Promise<Response> {
  return handleStripeWebhook(request, { ...(await getBillingServices()), defer: after });
}
