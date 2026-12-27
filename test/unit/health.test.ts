import { describe, expect, it } from 'vitest';

import { findProblems } from '@/server/billing/health';

const NOW = new Date('2027-01-01T12:00:00Z');
const minutesAgo = (minutes: number): Date => new Date(NOW.getTime() - minutes * 60_000);

const healthy = {
  oldest_due_seconds: 0,
  stopped_jobs: 0,
  last_reconcile_at: minutesAgo(60),
  last_cleanup_at: minutesAgo(24 * 60),
};

describe('findProblems', () => {
  it.each([
    ['everything ran on time', {}, []],
    ['a sync is 10 minutes late', { oldest_due_seconds: 600 }, []],
    ['a sync is later than that', { oldest_due_seconds: 601 }, ['sync_late']],
    ['a sync gave up', { stopped_jobs: 1 }, ['sync_stopped']],
    ['one reconcile was missed', { last_reconcile_at: minutesAgo(130) }, []],
    ['two were missed', { last_reconcile_at: minutesAgo(131) }, ['reconcile_overdue']],
    ['the reconciler never ran', { last_reconcile_at: null }, ['reconcile_overdue']],
    ['one cleanup was missed', { last_cleanup_at: minutesAgo(50 * 60) }, []],
    ['two were missed', { last_cleanup_at: minutesAgo(50 * 60 + 1) }, ['cleanup_overdue']],
    ['the cleanup never ran', { last_cleanup_at: null }, ['cleanup_overdue']],
  ])('%s', (_case, change, expected) => {
    expect(findProblems({ ...healthy, ...change }, true, NOW)).toEqual(expected);
  });

  it('does not expect a cleanup outside the demo', () => {
    expect(findProblems({ ...healthy, last_cleanup_at: null }, false, NOW)).toEqual([]);
  });
});
