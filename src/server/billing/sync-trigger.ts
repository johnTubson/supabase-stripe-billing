import { createHash, timingSafeEqual } from 'node:crypto';

import type { SyncWorker } from './sync-worker';

interface SyncTriggerDeps {
  readonly secret: string;
  readonly worker: Pick<SyncWorker, 'sweep'>;
  readonly defer: (work: () => Promise<void>) => void;
}

/** Hashing first gives both sides the same length, which timingSafeEqual requires. */
function matches(given: string, expected: string): boolean {
  const digest = (value: string): Buffer => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(given), digest(expected));
}

export function handleSyncTrigger(
  request: Request,
  { secret, worker, defer }: SyncTriggerDeps,
): Response {
  if (!matches(request.headers.get('authorization') ?? '', `Bearer ${secret}`)) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }
  // pg_net hangs up after a few seconds, so it gets an answer before the work starts.
  defer(() => worker.sweep());
  return Response.json({ started: true }, { status: 202 });
}
