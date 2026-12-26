'use client';

import { useActionState } from 'react';

import { buttonStyles } from '@/components/styles';

import { startDemo } from './actions';

export function StartDemo(): React.ReactElement {
  const [error, action, pending] = useActionState(startDemo, null);
  return (
    <form action={action} className="flex flex-col gap-3">
      <button aria-disabled={pending} className={`${buttonStyles.primary} self-start`}>
        {pending ? 'Preparing Your Teams…' : 'Try the Demo'}
      </button>
      <p aria-live="polite" className="text-muted text-sm">
        {error ?? 'No signup. You get two sample teams of your own.'}
      </p>
    </form>
  );
}
