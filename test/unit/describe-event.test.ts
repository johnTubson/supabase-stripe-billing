import { describe, expect, it } from 'vitest';

import { describeEvent } from '@/app/app/[org]/lab/describe-event';

describe('describeEvent', () => {
  it('tells apart the outcomes of one kind of log line', () => {
    const describeSync = (outcome: string): string | undefined =>
      describeEvent({ kind: 'sync_finished', fields: { outcome } })?.text;
    expect(describeSync('changed')).toBe('Synced, access updated');
    expect(describeSync('lease_lost')).toBe('Late write rejected');
  });

  it('leaves out the line that repeats a dropped webhook', () => {
    expect(describeEvent({ kind: 'webhook_received', fields: { outcome: 'ignored' } })).toBeNull();
  });

  it('shows the error code of a failed sync, whatever its outcome', () => {
    const fields = { outcome: 'retrying', code: 'stripe_timeout' };
    expect(describeEvent({ kind: 'sync_failed', fields })).toEqual({
      tone: 'warn',
      text: 'Sync failed, will retry',
      source: 'sync_failed retrying stripe_timeout',
    });
  });

  it('still shows a kind it does not know', () => {
    expect(describeEvent({ kind: 'sync_claim_failed', fields: {} })?.text).toBe(
      'sync claim failed',
    );
  });
});
