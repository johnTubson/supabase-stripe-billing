'use client';

import { useActionState } from 'react';

import { buttonStyles } from '@/components/styles';

import { submitProject } from './actions';

export function CreateProject({ org }: { readonly org: string }): React.ReactElement {
  const [error, action, pending] = useActionState(submitProject, null);
  return (
    <form action={action} className="flex w-full flex-wrap items-center gap-3">
      <input type="hidden" name="org" value={org} />
      <label htmlFor="project-name" className="sr-only">
        Project Name
      </label>
      <input
        id="project-name"
        name="name"
        required
        maxLength={80}
        autoComplete="off"
        placeholder="Quarterly report…"
        aria-describedby="project-error"
        className="border-line-strong bg-surface placeholder:text-muted h-10 min-w-0 flex-1 basis-48 rounded-md border px-3 text-base sm:text-sm"
      />
      <button aria-disabled={pending} className={buttonStyles.primary}>
        {pending ? 'Creating…' : 'Create Project'}
      </button>
      <p id="project-error" aria-live="polite" className="text-bad basis-full empty:hidden">
        {error}
      </p>
    </form>
  );
}
