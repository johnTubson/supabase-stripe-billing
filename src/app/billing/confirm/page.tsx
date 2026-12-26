import type { Metadata } from 'next';
import Link from 'next/link';
import { Suspense } from 'react';
import { z } from 'zod';

import { getPageClient } from '@/server/auth/session';

import { WaitForAccess } from './wait-for-access';

export const metadata: Metadata = { title: 'Confirming payment' };

export default function ConfirmPage({
  searchParams,
}: PageProps<'/billing/confirm'>): React.ReactElement {
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col justify-center gap-4 px-6 py-16">
      <Suspense fallback={<h1 className="text-3xl font-semibold">Confirming your payment…</h1>}>
        <PaymentStatus searchParams={searchParams} />
      </Suspense>
      <Link href="/" className="underline underline-offset-4">
        Back to the start
      </Link>
    </main>
  );
}

async function PaymentStatus({
  searchParams,
}: Pick<PageProps<'/billing/confirm'>, 'searchParams'>): Promise<React.ReactElement> {
  const org = z.uuid().safeParse((await searchParams).org);
  if (!org.success) return <Unavailable />;

  const client = await getPageClient();
  const { data, error } = await client
    .rpc('get_org_access', { p_org: org.data })
    .select('plan')
    .maybeSingle();
  if (error || data === null) return <Unavailable />;

  if (data.plan === 'free') return <WaitForAccess />;
  return <h1 className="text-3xl font-semibold">Payment confirmed. Your team is on Pro.</h1>;
}

function Unavailable(): React.ReactElement {
  return <h1 className="text-3xl font-semibold">We can&apos;t show this payment</h1>;
}
