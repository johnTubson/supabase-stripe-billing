import type { Metadata } from 'next';
import { Suspense } from 'react';

import { Card } from '@/components/card';
import { formatDate } from '@/components/format';
import { PageHeading } from '@/components/page-heading';
import { Skeleton } from '@/components/skeleton';
import { Status, type Tone } from '@/components/status';
import { getWorkspace, type Workspace } from '@/server/orgs/workspace';

import { OpenStripe } from './open-stripe';

type BillingPageProps = PageProps<'/app/[org]/billing'>;

export const metadata: Metadata = { title: 'Billing' };

export default function BillingPage({ params }: BillingPageProps): React.ReactElement {
  return (
    <>
      <PageHeading title="Billing">
        Payment happens on Stripe. This page shows the access your team has right now.
      </PageHeading>
      <Suspense fallback={<Skeleton label="Loading Plan…" />}>
        <Plan params={params} />
      </Suspense>
    </>
  );
}

interface Summary {
  readonly tone: Tone;
  readonly label: string;
  readonly detail: string;
}

function summarize(workspace: Workspace): Summary {
  const { subscriptionStatus, cancelAtPeriodEnd, currentPeriodEnd, graceEndsAt } = workspace;
  const until = currentPeriodEnd === null ? 'the end of the period' : formatDate(currentPeriodEnd);
  switch (subscriptionStatus) {
    case 'active':
    case 'trialing':
      return cancelAtPeriodEnd
        ? { tone: 'warn', label: 'Canceling', detail: `Pro stays on until ${until}.` }
        : { tone: 'good', label: 'Active', detail: `Renews on ${until}.` };
    case 'past_due':
      return graceEndsAt === null
        ? {
            tone: 'bad',
            label: 'Payment Failed',
            detail: 'Pro ended. Update the card to restore it.',
          }
        : {
            tone: 'warn',
            label: 'Payment Failed',
            detail: `Pro stays on until ${formatDate(graceEndsAt)}.`,
          };
    case 'unpaid':
    case 'paused':
      return {
        tone: 'bad',
        label: subscriptionStatus === 'unpaid' ? 'Unpaid' : 'Paused',
        detail: 'Pro is off until this is settled in Stripe.',
      };
    case 'incomplete':
      return { tone: 'warn', label: 'Incomplete', detail: 'The first payment did not go through.' };
    case 'incomplete_expired':
    case 'canceled':
    case null:
      return {
        tone: 'neutral',
        label: 'No Subscription',
        detail: 'Your team is on the Free plan.',
      };
    default:
      return subscriptionStatus satisfies never;
  }
}

/** Matches the server's rule for refusing a second checkout. */
const CAN_SUBSCRIBE: ReadonlySet<Workspace['subscriptionStatus']> = new Set([null, 'incomplete']);

async function Plan({ params }: Pick<BillingPageProps, 'params'>): Promise<React.ReactElement> {
  const { org } = await params;
  const workspace = await getWorkspace(org);
  const { plan, projectCount, maxProjects, canManage, subscriptionStatus } = workspace;
  const { tone, label, detail } = summarize(workspace);
  const canSubscribe = CAN_SUBSCRIBE.has(subscriptionStatus);

  return (
    <Card
      title={plan === 'pro' ? 'Pro Plan' : 'Free Plan'}
      description={detail}
      footer={
        canManage ? (
          <>
            <span className="text-muted">
              {canSubscribe
                ? 'Pro raises the limit to 100 projects.'
                : 'Change the card or cancel on Stripe.'}
            </span>
            {canSubscribe ? (
              <OpenStripe org={org} page="checkout" />
            ) : (
              <OpenStripe org={org} page="portal" />
            )}
          </>
        ) : (
          <span className="text-muted">Ask an owner or admin of the team to change the plan.</span>
        )
      }
    >
      <dl className="divide-line divide-y text-sm">
        <div className="flex items-center justify-between gap-4 py-3">
          <dt className="text-muted">Subscription</dt>
          <dd>
            <Status tone={tone}>{label}</Status>
          </dd>
        </div>
        <div className="flex items-center justify-between gap-4 py-3">
          <dt className="text-muted">Projects</dt>
          <dd className="tabular-nums">
            {projectCount} of {maxProjects}
          </dd>
        </div>
      </dl>
    </Card>
  );
}
