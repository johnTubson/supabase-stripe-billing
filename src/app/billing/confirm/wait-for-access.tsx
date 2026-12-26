'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';

const CHECK_EVERY_MS = 2_000;
const MAX_CHECKS = 30;

/** Asks the server again until it renders something else in place of this component. */
export function WaitForAccess(): React.ReactElement {
  const router = useRouter();
  const [checks, setChecks] = useState(0);

  useEffect(() => {
    if (checks >= MAX_CHECKS) return;
    const timer = setTimeout(() => {
      router.refresh();
      setChecks(checks + 1);
    }, CHECK_EVERY_MS);
    return () => clearTimeout(timer);
  }, [checks, router]);

  return (
    <div role="status" className="flex flex-col gap-4">
      <h1 className="text-3xl font-semibold">Confirming your payment…</h1>
      <p className="text-zinc-600 dark:text-zinc-400">
        {checks < MAX_CHECKS
          ? 'This usually takes a few seconds.'
          : 'This is taking longer than usual. You can close this page. If you paid, your team gets Pro as soon as Stripe confirms it.'}
      </p>
    </div>
  );
}
