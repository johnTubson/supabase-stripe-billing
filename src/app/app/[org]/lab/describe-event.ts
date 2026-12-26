import type { Tone } from '@/components/status';
import type { LabState } from '@/server/demo/demo-store';

export interface TimelineLine {
  readonly tone: Tone;
  readonly text: string;
  /** What the log line itself said. */
  readonly source: string;
}

type LoggedEvent = Pick<LabState['events'][number], 'kind' | 'fields'>;

const LINES: Readonly<Record<string, readonly [Tone, string] | null>> = {
  'webhook_received queued': ['good', 'Webhook saved, sync queued'],
  'webhook_received duplicate': ['neutral', 'Duplicate webhook ignored'],
  // The handler's side of a dropped webhook. The line about dropping it tells the story.
  'webhook_received ignored': null,
  webhook_dropped: ['bad', 'Webhook dropped on purpose'],
  'sync_finished changed': ['good', 'Synced, access updated'],
  'sync_finished unchanged': ['neutral', 'Synced, nothing to change'],
  'sync_finished lease_lost': ['warn', 'Late write rejected'],
  sync_failed: ['warn', 'Sync failed, will retry'],
  sync_stopped: ['bad', 'Sync stopped after 8 attempts'],
  multiple_live_subscriptions: ['bad', 'Two live subscriptions found'],
};

/** Null for lines that would only repeat another one. */
export function describeEvent({ kind, fields }: LoggedEvent): TimelineLine | null {
  const key = typeof fields.outcome === 'string' ? `${kind} ${fields.outcome}` : kind;
  const line = LINES[key] ?? LINES[kind];
  if (LINES[key] === null) return null;
  const [tone, text] = line ?? ['neutral', kind.replaceAll('_', ' ')];
  const extra = fields.event_type ?? fields.code;
  return { tone, text, source: extra == null ? key : `${key} ${extra}` };
}
