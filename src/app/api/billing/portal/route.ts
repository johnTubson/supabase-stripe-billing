import { handleHostedPageRequest } from '@/server/billing/billing-requests';
import { getBillingServices } from '@/server/billing/billing-services';

export const maxDuration = 60;

export function POST(request: Request): Promise<Response> {
  const services = getBillingServices();
  return handleHostedPageRequest(request, (actor) => services.checkout.openPortal(actor), services);
}
