import { describeError } from '@/server/billing/describe-error';
import type { Logger } from '@/server/logging/logger';
import type { StripeGateway } from '@/server/stripe/gateway';

import type { DemoStore, ExpiredTeam } from './demo-store';

const BATCH_SIZE = 50;
/** Stripe allows 25 requests a second in test mode, and visitors need some of them. */
const CONCURRENCY = 5;
/** The route is allowed 60 seconds. What is left over waits for the next run. */
const BUDGET_MS = 30_000;

interface CleanupDeps {
  readonly demo: Pick<DemoStore, 'listExpiredTeams' | 'deleteExpiredTeams' | 'finishCleanup'>;
  readonly stripe: Pick<StripeGateway, 'deleteCustomer'>;
  readonly log: Logger;
  readonly batchSize?: number;
}

/** Deletes demo teams after a day. Safe to run twice at once, or again after it died halfway. */
export async function cleanUpDemo({
  demo,
  stripe,
  log,
  batchSize = BATCH_SIZE,
}: CleanupDeps): Promise<void> {
  /** Stripe goes first: once a team is gone, nothing remembers its customer. */
  async function deleteCustomers(teams: readonly ExpiredTeam[]): Promise<readonly string[]> {
    const cleared: string[] = [];
    const queue = teams.values();
    const worker = async (): Promise<void> => {
      for (const { orgId, customerId } of queue) {
        try {
          if (customerId !== null) await stripe.deleteCustomer(customerId);
          cleared.push(orgId);
        } catch (error) {
          log('error', 'cleanup_customer_failed', { org_id: orgId, ...describeError(error) });
        }
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    return cleared;
  }

  const lastBatchAt = Date.now() + BUDGET_MS;
  let deleted = 0;
  try {
    for (;;) {
      const teams = await demo.listExpiredTeams(batchSize);
      const cleared = await deleteCustomers(teams);
      if (cleared.length > 0) await demo.deleteExpiredTeams(cleared);
      deleted += cleared.length;
      // A team that failed would only be listed again.
      const failed = teams.length - cleared.length;
      if (failed > 0) return log('error', 'cleanup_incomplete', { teams: deleted, failed });
      if (teams.length < batchSize) break;
      if (Date.now() >= lastBatchAt) return log('warn', 'cleanup_unfinished', { teams: deleted });
    }
    log('info', 'cleanup_finished', { teams: deleted, visitors: await demo.finishCleanup() });
  } catch (error) {
    log('error', 'cleanup_failed', { teams: deleted, ...describeError(error) });
  }
}
