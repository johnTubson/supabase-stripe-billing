import { createHash, timingSafeEqual } from 'node:crypto';

interface CronDeps {
  readonly secret: string;
  readonly run: () => Promise<void>;
  readonly defer: (work: () => Promise<void>) => void;
}

/** Hashing first gives both sides the same length, which timingSafeEqual requires. */
function matches(given: string, expected: string): boolean {
  const digest = (value: string): Buffer => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(given), digest(expected));
}

export function handleCronRequest(request: Request, { secret, run, defer }: CronDeps): Response {
  if (!matches(request.headers.get('authorization') ?? '', `Bearer ${secret}`)) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }
  // pg_net hangs up after a few seconds, so it gets an answer before the work starts.
  defer(run);
  return Response.json({ started: true }, { status: 202 });
}
