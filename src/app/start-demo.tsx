'use client';

import { useActionState } from 'react';

import { buttonStyles } from '@/components/styles';

import { startDemo, type StartDemoState } from './actions';
import { HumanCheck } from './human-check';

function describe(state: StartDemoState | null): string {
  switch (state?.kind) {
    case undefined:
      return 'No signup. You get two sample teams of your own, deleted after about a day.';
    case 'challenge':
      return 'One quick check that you are human…';
    case 'failed':
      return state.message;
    default:
      return state satisfies never;
  }
}

export function StartDemo(): React.ReactElement {
  const [state, action, pending] = useActionState(startDemo, null);
  return (
    <form action={action} className="flex flex-col gap-3">
      <button aria-disabled={pending} className={`${buttonStyles.primary} self-start`}>
        {pending ? 'Preparing Your Teams…' : 'Try the Demo'}
      </button>
      <p aria-live="polite" className="text-muted text-sm">
        {describe(state)}
      </p>
      {state?.kind === 'challenge' && <HumanCheck siteKey={state.siteKey} />}
    </form>
  );
}
