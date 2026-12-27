import { connection } from 'next/server';

import { getBillingServices } from '@/server/billing/billing-services';

export async function GET(): Promise<Response> {
  await connection();
  const { reportHealth } = await getBillingServices();
  return reportHealth();
}
