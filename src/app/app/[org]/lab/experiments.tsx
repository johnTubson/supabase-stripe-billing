'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState, useTransition } from 'react';

import { buttonStyles } from '@/components/styles';
import type { LabExperiment } from '@/server/demo/experiments';

import {
  readOtherTeam,
  runExperiment,
  type ExperimentResult,
  type TrespassResult,
} from './actions';

interface Experiment {
  readonly id: LabExperiment;
  readonly title: string;
  readonly text: string;
  readonly button: string;
  readonly done: string;
}

const EXPERIMENTS: readonly Experiment[] = [
  {
    id: 'drop_and_cancel',
    title: '1. Lose a Webhook',
    text: 'Cancels the subscription in Stripe and drops the webhook that says so. The app still shows it as active.',
    button: 'Drop Webhook & Cancel',
    done: 'Canceled in Stripe. The app was not told. Now run the reconciler.',
  },
  {
    id: 'reconcile',
    title: '2. Reconcile',
    text: 'Compares this team with Stripe and repairs it. In production this runs on a schedule.',
    button: 'Reconcile Now',
    done: 'Done. If something was lost, the repair is listed under Repairs.',
  },
  {
    id: 'send_three',
    title: 'Send It 3 Times',
    text: 'Delivers one signed webhook 3 times at once, as Stripe may do.',
    button: 'Send Webhook 3 Times',
    done: 'Done. The timeline shows 1 sync and 2 ignored duplicates.',
  },
  {
    id: 'stall_worker',
    title: 'Stall a Worker',
    text: 'One worker freezes while holding old data. A second takes over. Then the first wakes up and tries to save.',
    button: 'Stall the Worker',
    done: 'Done. The timeline shows the late write being rejected.',
  },
];

const PROBLEMS = {
  forbidden: 'You cannot run experiments on this team.',
  no_customer: 'Subscribe to Pro in Billing first.',
  not_subscribed: 'There is no live subscription to cancel. Subscribe again in Billing.',
  too_many: 'Your team ran many experiments. Try again in 10 minutes.',
  failed: 'The experiment did not finish. Try again in a moment.',
} as const satisfies Record<Exclude<ExperimentResult, 'done'>, string>;

const REFRESH_EVERY_MS = 2_000;
const REFRESHES = 4;

interface ExperimentsProps {
  readonly org: string;
  readonly hasCustomer: boolean;
  readonly isLive: boolean;
}

export function Experiments({ org, hasCustomer, isLive }: ExperimentsProps): React.ReactElement {
  const router = useRouter();
  const [running, setRunning] = useState<LabExperiment | null>(null);
  const [message, setMessage] = useState<{ id: LabExperiment; text: string } | null>(null);
  const [refreshes, setRefreshes] = useState(0);
  const [, startTransition] = useTransition();

  // Stripe sends its webhook a moment after the experiment ends.
  useEffect(() => {
    if (refreshes === 0) return;
    const timer = setTimeout(() => {
      router.refresh();
      setRefreshes(refreshes - 1);
    }, REFRESH_EVERY_MS);
    return () => clearTimeout(timer);
  }, [refreshes, router]);

  function start({ id, done }: Experiment): void {
    if (running !== null) return;
    setRunning(id);
    setMessage(null);
    startTransition(async () => {
      const result = await runExperiment(org, id).catch(() => 'failed' as const);
      setMessage({ id, text: result === 'done' ? done : PROBLEMS[result] });
      setRunning(null);
      setRefreshes(REFRESHES);
    });
  }

  function whyNot(id: LabExperiment): string | null {
    if (!hasCustomer) return PROBLEMS.no_customer;
    return id === 'drop_and_cancel' && !isLive ? PROBLEMS.not_subscribed : null;
  }

  return (
    <section aria-label="Experiments" className="grid min-w-0 gap-6 sm:grid-cols-2 lg:grid-cols-1">
      {EXPERIMENTS.map((experiment) => {
        const { id, title, text, button } = experiment;
        const blocked = whyNot(id);
        const note = message?.id === id ? message.text : blocked;
        return (
          <ExperimentCard key={id} title={title} text={text} note={note}>
            <button
              type="button"
              onClick={() => start(experiment)}
              disabled={blocked !== null}
              aria-disabled={blocked !== null || running !== null}
              className={buttonStyles.secondary}
            >
              {running === id ? 'Running…' : button}
            </button>
          </ExperimentCard>
        );
      })}
      <Trespass org={org} />
    </section>
  );
}

interface ExperimentCardProps {
  readonly title: string;
  readonly text: string;
  readonly note: React.ReactNode;
  readonly children: React.ReactNode;
}

function ExperimentCard({ title, text, note, children }: ExperimentCardProps): React.ReactElement {
  return (
    <article className="border-line bg-surface flex min-w-0 flex-col items-start gap-3 rounded-xl border p-6 last:sm:col-span-full">
      <h2 className="font-semibold tracking-tight">{title}</h2>
      <p className="text-muted flex-1 text-sm text-pretty">{text}</p>
      {children}
      <div aria-live="polite" className="w-full min-w-0 text-sm empty:hidden">
        {note}
      </div>
    </article>
  );
}

function Trespass({ org }: { readonly org: string }): React.ReactElement {
  const [result, setResult] = useState<TrespassResult | null>(null);
  const [failed, setFailed] = useState(false);
  const [pending, startTransition] = useTransition();

  function read(): void {
    startTransition(async () => {
      const answer = await readOtherTeam(org).catch(() => null);
      setResult(answer);
      setFailed(answer === null);
    });
  }

  const note =
    result === null ? (
      failed ? (
        PROBLEMS.failed
      ) : null
    ) : (
      <>
        <p className="bg-page border-line rounded-md border p-3 font-mono text-xs break-all">
          {result.request}
        </p>
        <p className="mt-2">
          {result.rowsReturned} rows returned. The team has {result.rowsInTable}.
        </p>
      </>
    );

  return (
    <ExperimentCard
      title="Read Another Team"
      text="Asks the database for the projects of Rival Inc, signed in as you. No code in the app filters the answer."
      note={note}
    >
      <button
        type="button"
        onClick={read}
        aria-disabled={pending}
        className={buttonStyles.secondary}
      >
        {pending ? 'Reading…' : 'Read Their Projects'}
      </button>
    </ExperimentCard>
  );
}
