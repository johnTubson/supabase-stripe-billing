'use client';

import { buttonStyles } from './styles';

export function ErrorPanel({ retry }: { readonly retry: () => void }): React.ReactElement {
  return (
    <div role="alert" className="flex flex-col items-start gap-4 py-12">
      <h1 className="text-2xl font-semibold tracking-tight">This Page Did Not Load</h1>
      <p className="text-muted">Something failed on our side. Try again in a moment.</p>
      <button type="button" onClick={retry} className={buttonStyles.secondary}>
        Try Again
      </button>
    </div>
  );
}
