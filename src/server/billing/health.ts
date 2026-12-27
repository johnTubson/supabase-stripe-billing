import { z } from 'zod';

import type { ServiceClient } from '@/server/db/service-client';
import type { Logger } from '@/server/logging/logger';

import { describeError } from './describe-error';
import { SyncStoreError } from './sync-store';

// The generated types cannot tell which columns of a function are nullable.
const healthSchema = z.object({
  oldest_due_seconds: z.int(),
  stopped_jobs: z.int(),
  last_reconcile_at: z.coerce.date().nullable(),
  last_cleanup_at: z.coerce.date().nullable(),
});

type HealthRow = z.infer<typeof healthSchema>;

export type HealthProblem = 'sync_late' | 'sync_stopped' | 'reconcile_overdue' | 'cleanup_overdue';

const MINUTE = 60_000;
const MAX_SYNC_DELAY_SECONDS = 600;
// Both schedules may miss one run before anyone is told.
const MAX_RECONCILE_AGE = 130 * MINUTE;
const MAX_CLEANUP_AGE = 50 * 60 * MINUTE;

export function findProblems(row: HealthRow, isDemo: boolean, now: Date): readonly HealthProblem[] {
  const isOlderThan = (date: Date | null, age: number): boolean =>
    date === null || now.getTime() - date.getTime() > age;
  const checks: Readonly<Record<HealthProblem, boolean>> = {
    sync_late: row.oldest_due_seconds > MAX_SYNC_DELAY_SECONDS,
    sync_stopped: row.stopped_jobs > 0,
    reconcile_overdue: isOlderThan(row.last_reconcile_at, MAX_RECONCILE_AGE),
    cleanup_overdue: isDemo && isOlderThan(row.last_cleanup_at, MAX_CLEANUP_AGE),
  };
  const all = ['sync_late', 'sync_stopped', 'reconcile_overdue', 'cleanup_overdue'] as const;
  return all.filter((problem) => checks[problem]);
}

interface HealthDeps {
  readonly client: ServiceClient;
  readonly isDemo: boolean;
  readonly log: Logger;
}

/** Public, so it holds counts and times only. Anything but a 200 should wake someone up. */
export async function reportHealth({ client, isDemo, log }: HealthDeps): Promise<Response> {
  const headers = { 'Cache-Control': 'no-store' };
  try {
    const { data, error } = await client.rpc('get_health').single();
    if (error) throw new SyncStoreError(error.code || 'unreachable');
    const row = healthSchema.parse(data);
    const problems = findProblems(row, isDemo, new Date());
    return Response.json(
      {
        status: problems.length === 0 ? 'ok' : 'degraded',
        problems,
        oldestDueSeconds: row.oldest_due_seconds,
        stoppedJobs: row.stopped_jobs,
        lastReconcileAt: row.last_reconcile_at,
        lastCleanupAt: row.last_cleanup_at,
      },
      { status: problems.length === 0 ? 200 : 503, headers },
    );
  } catch (error) {
    log('error', 'health_check_failed', { ...describeError(error) });
    return Response.json({ status: 'down' }, { status: 503, headers });
  }
}
