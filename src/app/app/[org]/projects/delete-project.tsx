'use client';

import { useActionState, useState } from 'react';

import { buttonStyles } from '@/components/styles';

import { submitDeletion } from './actions';

interface DeleteProjectProps {
  readonly org: string;
  readonly id: string;
  readonly name: string;
}

export function DeleteProject({ org, id, name }: DeleteProjectProps): React.ReactElement {
  const [asking, setAsking] = useState(false);
  const [error, action, pending] = useActionState(submitDeletion, null);

  if (!asking) {
    return (
      <button
        type="button"
        onClick={() => setAsking(true)}
        aria-label={`Delete ${name}`}
        className={buttonStyles.secondary}
      >
        Delete
      </button>
    );
  }
  return (
    <form action={action} className="flex shrink-0 flex-wrap items-center justify-end gap-2">
      <input type="hidden" name="org" value={org} />
      <input type="hidden" name="id" value={id} />
      <span aria-live="polite" className="text-bad text-sm empty:hidden">
        {error}
      </span>
      <button type="button" onClick={() => setAsking(false)} className={buttonStyles.secondary}>
        Keep
      </button>
      {/* Takes over the focus from the button it replaces, so keyboard users keep their place. */}
      <button
        ref={(button) => button?.focus()}
        aria-disabled={pending}
        aria-label={`Confirm Deleting ${name}`}
        className={buttonStyles.danger}
      >
        {pending ? 'Deleting…' : 'Confirm Delete'}
      </button>
    </form>
  );
}
