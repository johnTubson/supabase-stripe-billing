'use client';

import { useState } from 'react';
import { z } from 'zod/mini';

import { buttonStyles } from '@/components/styles';

const answerSchema = z.union([z.object({ url: z.url() }), z.object({ error: z.string() })]);

const LABELS = {
  checkout: 'Subscribe to Pro',
  portal: 'Manage Subscription',
} as const;

const PROBLEMS: Readonly<Record<string, string>> = {
  already_subscribed: 'Your team already has a subscription. Reload the page in a moment.',
  not_signed_in: 'Your session ended. Go back to the start page.',
  too_many_requests: 'Your team opened Stripe very often. Try again in 10 minutes.',
  forbidden: 'Only owners and admins can change the plan.',
};

interface OpenStripeProps {
  readonly org: string;
  readonly page: keyof typeof LABELS;
}

async function requestPage(page: string, orgId: string): Promise<z.infer<typeof answerSchema>> {
  try {
    const response = await fetch(`/api/billing/${page}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ orgId }),
    });
    return answerSchema.parse(await response.json());
  } catch {
    return { error: 'unreachable' };
  }
}

export function OpenStripe({ org, page }: OpenStripeProps): React.ReactElement {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function open(): Promise<void> {
    if (pending) return;
    setPending(true);
    setError(null);
    const answer = await requestPage(page, org);
    if ('url' in answer) {
      window.location.assign(answer.url);
      return;
    }
    setError(PROBLEMS[answer.error] ?? 'Stripe did not answer. Try again in a moment.');
    setPending(false);
  }

  return (
    <div className="flex flex-wrap items-center gap-3">
      <p aria-live="polite" className="text-bad empty:hidden">
        {error}
      </p>
      <button
        type="button"
        onClick={() => void open()}
        aria-disabled={pending}
        className={page === 'checkout' ? buttonStyles.primary : buttonStyles.secondary}
      >
        {pending ? 'Opening Stripe…' : LABELS[page]}
      </button>
    </div>
  );
}
