'use server';

import { redirect } from 'next/navigation';

import { getActionClient, getUserId } from '@/server/auth/session';
import { getBillingServices } from '@/server/billing/billing-services';
import { describeError } from '@/server/billing/describe-error';

/** Signs the visitor in without a form. Returns a message only when that fails. */
export async function startDemo(): Promise<string> {
  const { demo, log } = await getBillingServices();
  if (demo === null) return 'The demo is switched off on this server.';

  let orgId: string;
  try {
    let userId = await getUserId();
    if (userId === null) {
      const client = await getActionClient();
      const { data, error } = await client.auth.signInAnonymously();
      if (error || data.user === null) {
        log('warn', 'demo_sign_in_failed', { code: error?.code ?? null });
        return 'Too many people are trying the demo right now. Try again in a few minutes.';
      }
      userId = data.user.id;
    }
    orgId = await demo.demo.start(userId);
  } catch (error) {
    log('error', 'demo_start_failed', { ...describeError(error) });
    return 'The demo could not start. Try again in a moment.';
  }
  redirect(`/app/${orgId}/billing`);
}
