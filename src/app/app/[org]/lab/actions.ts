'use server';

import { refresh } from 'next/cache';
import { z } from 'zod';

import { getActionClient, getUserId } from '@/server/auth/session';
import { getBillingServices } from '@/server/billing/billing-services';
import { describeError } from '@/server/billing/describe-error';
import { LAB_EXPERIMENTS } from '@/server/demo/experiments';
import type { LabOutcome } from '@/server/demo/lab';

const experimentSchema = z.object({
  org: z.uuid(),
  experiment: z.enum(LAB_EXPERIMENTS),
});

export type ExperimentResult = LabOutcome | 'failed';

export async function runExperiment(org: string, experiment: string): Promise<ExperimentResult> {
  const input = experimentSchema.safeParse({ org, experiment });
  const [{ demo, log }, userId] = await Promise.all([getBillingServices(), getUserId()]);
  if (!input.success || demo === null || userId === null) return 'forbidden';
  // Asked for up front: refresh() throws once the visitor has left, and that would log a false error.
  refresh();
  try {
    const actor = { orgId: input.data.org, userId };
    return await demo.lab.run(actor, input.data.experiment);
  } catch (error) {
    log('error', 'lab_failed', { org_id: input.data.org, ...describeError(error) });
    return 'failed';
  }
}

export interface TrespassResult {
  /** The query as Supabase receives it. */
  readonly request: string;
  readonly rowsReturned: number;
  readonly rowsInTable: number;
}

/** Runs as the visitor. Only row level security stands between them and the other team. */
export async function readOtherTeam(org: string): Promise<TrespassResult | null> {
  const [{ demo }, userId] = await Promise.all([getBillingServices(), getUserId()]);
  if (!z.uuid().safeParse(org).success || demo === null || userId === null) return null;
  const lab = await demo.demo.getLab(org, userId);
  if (lab === null) return null;

  const client = await getActionClient();
  const { data, error } = await client
    .from('projects')
    .select('id, name')
    .eq('org_id', lab.rivalOrgId)
    .limit(10);
  if (error) return null;
  return {
    request: `GET /rest/v1/projects?select=id,name&org_id=eq.${lab.rivalOrgId}`,
    rowsReturned: data.length,
    rowsInTable: lab.rivalProjectCount,
  };
}
