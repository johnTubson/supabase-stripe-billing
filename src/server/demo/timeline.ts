import { describeError } from '@/server/billing/describe-error';
import type { Logger } from '@/server/logging/logger';

import type { DemoStore, LabEvent } from './demo-store';

export interface Timeline {
  readonly log: Logger;
  /** Saves what was logged so far. Runs by itself after the response, too. */
  flush(): Promise<void>;
}

/** Copies the app's own log lines to the lab, so visitors see what the app did, not a script. */
export function createTimeline(
  base: Logger,
  store: Pick<DemoStore, 'recordEvents'>,
  defer: (work: () => Promise<void>) => void,
): Timeline {
  const pending: LabEvent[] = [];

  async function flush(): Promise<void> {
    const events = pending.splice(0);
    if (events.length === 0) return;
    try {
      await store.recordEvents(events);
    } catch (error) {
      base('warn', 'timeline_not_saved', { ...describeError(error) });
    }
  }

  return {
    flush,
    log: (level, event, fields = {}) => {
      base(level, event, fields);
      const { customer_id: customerId, ...rest } = fields;
      if (typeof customerId !== 'string') return;
      pending.push({ customerId, kind: event, fields: rest, at: new Date() });
      if (pending.length === 1) defer(flush);
    },
  };
}
