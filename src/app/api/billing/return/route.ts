import { after, connection } from 'next/server';

import { handleCheckoutReturn } from '@/server/billing/billing-requests';
import { getBillingServices } from '@/server/billing/billing-services';

export const maxDuration = 60;

export async function GET(request: Request): Promise<Response> {
  await connection();
  return handleCheckoutReturn(request, { ...(await getBillingServices()), defer: after });
}
