'use server';

import { redirect } from 'next/navigation';
import { z } from 'zod';

import { getActionClient, getUserId } from '@/server/auth/session';
import { getBillingServices } from '@/server/billing/billing-services';
import { describeError } from '@/server/billing/describe-error';

export type StartDemoState =
  | { readonly kind: 'failed'; readonly message: string }
  | { readonly kind: 'challenge'; readonly siteKey: string };

/** Turnstile adds this field to the form it sits in. */
const captchaTokenSchema = z.string().min(1).max(2048);

/** Signs the visitor in without a signup, after a Turnstile check when the server asks for one. */
export async function startDemo(
  _previous: StartDemoState | null,
  form: FormData,
): Promise<StartDemoState> {
  const failed = (message: string): StartDemoState => ({ kind: 'failed', message });
  const { demo, log, turnstileSiteKey } = await getBillingServices();
  if (demo === null) return failed('The demo is switched off on this server.');

  let orgId: string | null;
  try {
    const known = await getUserId();
    orgId = known === null ? null : await demo.demo.start(known);
    if (orgId === null) {
      const token = captchaTokenSchema.safeParse(form.get('cf-turnstile-response'));
      if (turnstileSiteKey !== null && !token.success) {
        return { kind: 'challenge', siteKey: turnstileSiteKey };
      }
      const client = await getActionClient();
      const { data, error } = await client.auth.signInAnonymously(
        token.success ? { options: { captchaToken: token.data } } : undefined,
      );
      if (error || data.user === null) {
        log('warn', 'demo_sign_in_failed', { code: error?.code ?? null });
        return failed(
          error?.code === 'captcha_failed'
            ? 'The check that you are human did not pass. Try again.'
            : 'Too many people are trying the demo right now. Try again in a few minutes.',
        );
      }
      orgId = await demo.demo.start(data.user.id);
    }
  } catch (error) {
    log('error', 'demo_start_failed', { ...describeError(error) });
    return failed('The demo could not start. Try again in a moment.');
  }
  if (orgId === null) return failed('The demo could not start. Try again in a moment.');
  redirect(`/app/${orgId}/billing`);
}
