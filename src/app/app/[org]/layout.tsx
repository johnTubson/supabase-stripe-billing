import Link from 'next/link';
import { Suspense } from 'react';

import { formatDate } from '@/components/format';
import { getBillingServices } from '@/server/billing/billing-services';
import { getWorkspace } from '@/server/orgs/workspace';

import { Tabs } from './tabs';

type WorkspaceLayoutProps = LayoutProps<'/app/[org]'>;

export default function WorkspaceLayout({
  children,
  params,
}: WorkspaceLayoutProps): React.ReactElement {
  return (
    <>
      <header className="border-line bg-surface border-b">
        <div className="mx-auto w-full max-w-5xl px-6">
          <Suspense fallback={<p className="text-muted h-24 pt-4 text-sm">Loading Team…</p>}>
            <TeamHeader params={params} />
          </Suspense>
        </div>
      </header>
      <main id="main" className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-8 px-6 py-10">
        <Suspense>
          <PaymentWarning params={params} />
        </Suspense>
        {children}
      </main>
    </>
  );
}

type WithParams = Pick<WorkspaceLayoutProps, 'params'>;

async function TeamHeader({ params }: WithParams): Promise<React.ReactElement> {
  const { org } = await params;
  const { name, plan, teams, canManage } = await getWorkspace(org);
  const { demo } = await getBillingServices();
  return (
    <>
      <div className="flex h-14 items-center gap-3 text-sm">
        <Link href="/" className="font-semibold tracking-tight" translate="no">
          Billing
        </Link>
        <span aria-hidden="true" className="text-line-strong">
          /
        </span>
        {/* Keyed by team so the menu closes after switching. */}
        <details key={org} className="relative min-w-0">
          <summary className="hover:bg-hover flex cursor-pointer items-center gap-2 rounded-md px-2 py-1 font-medium">
            <span className="truncate">{name}</span>
            <span className="sr-only">, Switch Team</span>
            <span aria-hidden="true" className="text-muted text-xs">
              ▾
            </span>
          </summary>
          <ul className="border-line bg-surface absolute z-10 mt-2 w-56 rounded-xl border p-2 shadow-lg">
            {teams.map((team) => (
              <li key={team.id}>
                <Link
                  href={`/app/${team.id}/billing`}
                  aria-current={team.id === org ? 'true' : undefined}
                  className="hover:bg-hover aria-[current]:text-ink text-muted block truncate rounded-md px-3 py-2"
                >
                  {team.name}
                </Link>
              </li>
            ))}
          </ul>
        </details>
        <span className="border-line-strong rounded-full border px-2 py-0.5 text-xs font-medium">
          {plan === 'pro' ? 'Pro' : 'Free'}
        </span>
      </div>
      <Tabs org={org} showLab={demo !== null && canManage} />
    </>
  );
}

async function PaymentWarning({ params }: WithParams): Promise<React.ReactElement | null> {
  const { org } = await params;
  const { graceEndsAt } = await getWorkspace(org);
  if (graceEndsAt === null) return null;
  return (
    <p role="status" className="border-warn text-warn rounded-md border px-4 py-3 text-sm">
      Payment failed. Your team keeps Pro until {formatDate(graceEndsAt)}. Update the card in
      Billing before then.
    </p>
  );
}
