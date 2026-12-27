import { after, connection } from 'next/server';

import { getBillingServices } from '@/server/billing/billing-services';
import { handleCronRequest } from '@/server/billing/cron-request';

export const maxDuration = 60;

/** A GET, because that is what Vercel's scheduler sends. */
export async function GET(request: Request): Promise<Response> {
  await connection();
  const { cronSecret: secret, demo } = await getBillingServices();
  if (demo === null) return Response.json({ error: 'not_found' }, { status: 404 });
  return handleCronRequest(request, { secret, run: demo.cleanUp, defer: after });
}
