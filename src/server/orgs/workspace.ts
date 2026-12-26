import 'server-only';

import { notFound, redirect } from 'next/navigation';
import { cache } from 'react';
import { z } from 'zod';

import { getPageClient } from '@/server/auth/session';
import { Constants } from '@/server/db/database.types';

import { INSUFFICIENT_PRIVILEGE } from './postgres-codes';

const { org_role, subscription_status } = Constants.public.Enums;

// The generated types cannot tell which columns of a function are nullable.
const workspaceSchema = z
  .object({
    name: z.string(),
    role: z.enum(org_role),
    plan: z.enum(['free', 'pro']),
    max_projects: z.int(),
    grace_ends_at: z.coerce.date().nullable(),
    project_count: z.int(),
    subscription_status: z.enum(subscription_status).nullable(),
    cancel_at_period_end: z.boolean().nullable(),
    current_period_end: z.coerce.date().nullable(),
    teams: z.array(z.object({ id: z.uuid(), name: z.string() })),
  })
  .transform((row) => ({
    name: row.name,
    canManage: row.role !== 'member',
    plan: row.plan,
    maxProjects: row.max_projects,
    graceEndsAt: row.grace_ends_at,
    projectCount: row.project_count,
    subscriptionStatus: row.subscription_status,
    cancelAtPeriodEnd: row.cancel_at_period_end ?? false,
    currentPeriodEnd: row.current_period_end,
    teams: row.teams,
  }));

export type Workspace = Readonly<z.infer<typeof workspaceSchema>>;

/** Shared by the header and the page of one request. Leaves the page if the team is not visible. */
export const getWorkspace = cache(async (orgId: string): Promise<Workspace> => {
  if (!z.uuid().safeParse(orgId).success) notFound();
  const client = await getPageClient();
  const { data, error } = await client.rpc('get_workspace', { p_org: orgId }).maybeSingle();
  if (error?.code === INSUFFICIENT_PRIVILEGE) redirect('/');
  if (error) throw new Error(`get_workspace failed: ${error.code}`);
  if (data === null) notFound();
  return workspaceSchema.parse(data);
});
