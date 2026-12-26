import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { z } from 'zod';

import { buttonStyles } from '@/components/styles';
import { getWorkspace } from '@/server/orgs/workspace';

import { WaitForAccess } from './wait-for-access';

type ConfirmPageProps = PageProps<'/billing/confirm'>;

export const metadata: Metadata = { title: 'Confirming payment' };

export default function ConfirmPage({ searchParams }: ConfirmPageProps): React.ReactElement {
  return (
    <main
      id="main"
      className="mx-auto flex w-full max-w-5xl flex-1 flex-col items-start justify-center gap-4 px-6 py-16"
    >
      <Suspense fallback={<Heading>Confirming Your Payment…</Heading>}>
        <PaymentStatus searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

async function PaymentStatus({
  searchParams,
}: Pick<ConfirmPageProps, 'searchParams'>): Promise<React.ReactElement> {
  const org = z.uuid().safeParse((await searchParams).org);
  if (!org.success) notFound();
  const { plan, name } = await getWorkspace(org.data);

  return (
    <>
      {plan === 'free' ? (
        <WaitForAccess />
      ) : (
        <>
          <Heading>Payment Confirmed</Heading>
          <p className="text-muted">{name} is on Pro.</p>
        </>
      )}
      <Link href={`/app/${org.data}/billing`} className={buttonStyles.secondary}>
        Go to Billing
      </Link>
    </>
  );
}

function Heading({ children }: { readonly children: string }): React.ReactElement {
  return <h1 className="text-3xl font-semibold tracking-tighter">{children}</h1>;
}
