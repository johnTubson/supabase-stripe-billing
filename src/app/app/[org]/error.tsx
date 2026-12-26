'use client';

import { ErrorPanel } from '@/components/error-panel';

export default function WorkspaceError({
  reset,
}: {
  readonly reset: () => void;
}): React.ReactElement {
  return <ErrorPanel retry={reset} />;
}
