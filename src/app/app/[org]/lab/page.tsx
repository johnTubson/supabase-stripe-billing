import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';

import { Card } from '@/components/card';
import { formatTime } from '@/components/format';
import { PageHeading } from '@/components/page-heading';
import { Skeleton } from '@/components/skeleton';
import { Status, type Tone } from '@/components/status';
import { getUserId } from '@/server/auth/session';
import { getBillingServices } from '@/server/billing/billing-services';
import type { LabView } from '@/server/demo/lab';

import { describeEvent } from './describe-event';
import { Experiments } from './experiments';

type LabPageProps = PageProps<'/app/[org]/lab'>;

export const metadata: Metadata = { title: 'Failure Lab' };

export default function LabPage({ params }: LabPageProps): React.ReactElement {
  return (
    <>
      <PageHeading title="Failure Lab">
        Break this team&rsquo;s billing and watch it recover. This app simulates the faults, not
        Stripe. They touch only this team and end after 10&nbsp;minutes.
      </PageHeading>
      <Suspense fallback={<Skeleton label="Asking Stripe…" />}>
        <Lab params={params} />
      </Suspense>
    </>
  );
}

async function loadLab(orgId: string): Promise<LabView> {
  const { demo } = await getBillingServices();
  const userId = await getUserId();
  if (demo === null || userId === null) notFound();
  return (await demo.lab.view({ orgId, userId })) ?? notFound();
}

const LIVE: ReadonlySet<string> = new Set(['active', 'trialing', 'past_due']);

interface SubscriptionLine {
  readonly id: string;
  readonly status: string;
}

/** One line per side: the live subscription if there is one, or the state of the last. */
function headline(subscriptions: readonly SubscriptionLine[]): string {
  const shown = subscriptions.find(({ status }) => LIVE.has(status)) ?? subscriptions[0];
  return shown?.status ?? 'no subscription';
}

function inStep(app: readonly SubscriptionLine[], stripe: readonly SubscriptionLine[]): boolean {
  const known = new Map(app.map(({ id, status }) => [id, status]));
  return app.length === stripe.length && stripe.every(({ id, status }) => known.get(id) === status);
}

async function Lab({ params }: Pick<LabPageProps, 'params'>): Promise<React.ReactElement> {
  const { org } = await params;
  const { state, stripe } = await loadLab(org);
  const matches = stripe !== null && inStep(state.subscriptions, stripe);
  const timeline = state.events.flatMap((event) => {
    const line = describeEvent(event);
    return line === null ? [] : [{ ...line, id: event.id, at: event.at }];
  });

  return (
    <>
      <section
        aria-label="Comparison"
        className="border-line bg-surface divide-line grid divide-y rounded-xl border sm:grid-cols-3 sm:divide-x sm:divide-y-0"
      >
        <Side title="What Stripe Says" value={stripe === null ? 'unreachable' : headline(stripe)} />
        <Side title="What the App Says" value={headline(state.subscriptions)} />
        <div className="flex flex-col justify-between gap-3 p-6" aria-live="polite">
          <h2 className="text-muted text-sm">Verdict</h2>
          <Verdict matches={matches} asked={stripe !== null} />
          <p className="text-muted text-sm">
            {state.droppingUntil === null
              ? 'Webhooks are arriving.'
              : `Dropping webhooks until ${formatTime(state.droppingUntil)} UTC.`}
          </p>
        </div>
      </section>

      {state.customerId === null ? (
        <Card title="Subscribe First">
          <p className="text-muted text-sm">
            The experiments need a subscription to break. It is a test payment, so nothing is
            charged.{' '}
            <Link href={`/app/${org}/billing`} className="text-ink underline underline-offset-4">
              Go to Billing
            </Link>
          </p>
        </Card>
      ) : null}

      <div className="grid items-start gap-6 lg:grid-cols-2">
        <Experiments
          org={org}
          hasCustomer={state.customerId !== null}
          isLive={stripe !== null && stripe.some(({ status }) => LIVE.has(status))}
        />
        <div className="grid min-w-0 gap-6">
          <Card title="Repairs" description="Written only when the reconciler finds a lost change.">
            {state.repairs.length === 0 ? (
              <p className="text-muted text-sm">No repairs yet.</p>
            ) : (
              <ol className="flex flex-col gap-3">
                {state.repairs.map(({ id, at, before, after }) => (
                  <li key={id} className="grid grid-cols-[auto_1fr] gap-x-4 text-sm">
                    <time dateTime={at.toISOString()} className="text-muted font-mono tabular-nums">
                      {formatTime(at)}
                    </time>
                    <p className="font-mono">
                      {headline(before)} <span aria-label="became">→</span> {headline(after)}
                    </p>
                  </li>
                ))}
              </ol>
            )}
          </Card>
          <Card title="Timeline" description="The app’s own log lines for this team, newest first.">
            {timeline.length === 0 ? (
              <p className="text-muted text-sm">Nothing has happened yet.</p>
            ) : (
              <ol className="flex flex-col gap-3">
                {timeline.map(({ id, at, tone, text, source }) => (
                  <li key={id} className="grid grid-cols-[auto_1fr] gap-x-4 text-sm">
                    <time dateTime={at.toISOString()} className="text-muted font-mono tabular-nums">
                      {formatTime(at)}
                    </time>
                    <div className="min-w-0">
                      <Status tone={tone}>{text}</Status>
                      <p className="text-muted truncate font-mono text-xs" translate="no">
                        {source}
                      </p>
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}

function Side({
  title,
  value,
}: {
  readonly title: string;
  readonly value: string;
}): React.ReactElement {
  return (
    <div className="flex min-w-0 flex-col gap-3 p-6">
      <h2 className="text-muted text-sm">{title}</h2>
      <p className="font-mono text-xl tracking-tight break-words">{value}</p>
    </div>
  );
}

function Verdict({
  matches,
  asked,
}: {
  readonly matches: boolean;
  readonly asked: boolean;
}): React.ReactElement {
  const [tone, text]: readonly [Tone, string] = !asked
    ? ['neutral', 'Unknown']
    : matches
      ? ['good', 'They Agree']
      : ['bad', 'They Disagree'];
  return (
    <p className="font-medium">
      <Status tone={tone}>{text}</Status>
    </p>
  );
}
