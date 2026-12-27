import { z } from 'zod';

import type { Logger } from '@/server/logging/logger';
import { StripeGatewayError } from '@/server/stripe/gateway';

import {
  BillingRefusal,
  type BillingActor,
  type BillingRefusalReason,
  type Checkout,
} from './checkout';
import { describeError } from './describe-error';
import type { SyncWorker } from './sync-worker';

const orgIdSchema = z.uuid();
const bodySchema = z.object({ orgId: orgIdSchema });

const REFUSAL_STATUS = {
  forbidden: 403,
  already_subscribed: 409,
  no_billing_account: 409,
  plan_not_for_sale: 503,
  too_many_requests: 429,
} as const satisfies Record<BillingRefusalReason, number>;

interface BillingRequestDeps {
  readonly getUserId: () => Promise<string | null>;
  readonly log: Logger;
}

interface ReturnDeps extends BillingRequestDeps {
  readonly checkout: Pick<Checkout, 'returned'>;
  readonly worker: Pick<SyncWorker, 'syncCustomer'>;
  readonly appUrl: string;
  readonly defer: (work: () => Promise<void>) => void;
}

async function readOrgId(request: Request): Promise<string | null> {
  try {
    return bodySchema.parse(await request.json()).orgId;
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof z.ZodError) return null;
    throw error;
  }
}

/** Answers with the Stripe page the browser should open next. */
export async function handleHostedPageRequest(
  request: Request,
  createUrl: (actor: BillingActor) => Promise<string>,
  { getUserId, log }: BillingRequestDeps,
): Promise<Response> {
  const orgId = await readOrgId(request);
  if (orgId === null) return Response.json({ error: 'invalid_request' }, { status: 400 });
  try {
    const userId = await getUserId();
    if (userId === null) return Response.json({ error: 'not_signed_in' }, { status: 401 });
    return Response.json({ url: await createUrl({ orgId, userId }) });
  } catch (error) {
    if (error instanceof BillingRefusal) {
      return Response.json({ error: error.reason }, { status: REFUSAL_STATUS[error.reason] });
    }
    log('error', 'billing_request_failed', { org_id: orgId, ...describeError(error) });
    return error instanceof StripeGatewayError
      ? Response.json({ error: 'payment_provider_failed' }, { status: 502 })
      : Response.json({ error: 'internal_error' }, { status: 500 });
  }
}

/**
 * Where Stripe sends the browser after paying. Reaching this URL proves nothing, so it only asks
 * for a sync. The page it leads to shows whatever access the database gives.
 */
export async function handleCheckoutReturn(
  request: Request,
  { getUserId, log, checkout, worker, appUrl, defer }: ReturnDeps,
): Promise<Response> {
  const redirectTo = (path: string): Response =>
    new Response(null, { status: 303, headers: { Location: new URL(path, appUrl).href } });

  const orgId = orgIdSchema.safeParse(new URL(request.url).searchParams.get('org'));
  if (!orgId.success) return redirectTo('/');
  try {
    const userId = await getUserId();
    if (userId === null) return redirectTo('/');
    const customerId = await checkout.returned({ orgId: orgId.data, userId });
    defer(() => worker.syncCustomer(customerId, null));
  } catch (error) {
    if (error instanceof BillingRefusal) return redirectTo('/');
    // Still shows the page: the webhook or the reconciler can finish the job.
    log('error', 'checkout_return_failed', { org_id: orgId.data, ...describeError(error) });
  }
  return redirectTo(`/billing/confirm?org=${orgId.data}`);
}
