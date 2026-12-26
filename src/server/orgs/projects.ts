import { z } from 'zod';

import type { SessionClient } from '@/server/auth/session';

import { CHECK_VIOLATION } from './postgres-codes';

const PAGE_SIZE = 20;

export interface Project {
  readonly id: string;
  readonly name: string;
  readonly createdAt: Date;
}

export interface ProjectPage {
  readonly projects: readonly Project[];
  /** Pass it back as `before` to get the next page. */
  readonly nextCursor: string | null;
}

const cursorSchema = z
  .string()
  .transform((value) => value.split('_'))
  .pipe(z.tuple([z.iso.datetime({ offset: true }), z.uuid()]));

/** Newest first. An unreadable cursor gives the first page. */
export async function listProjects(
  client: SessionClient,
  orgId: string,
  before?: string,
): Promise<ProjectPage> {
  let query = client
    .from('projects')
    .select('id, name, created_at')
    .eq('org_id', orgId)
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(PAGE_SIZE + 1);
  const cursor = cursorSchema.safeParse(before);
  if (cursor.success) {
    const [createdAt, id] = cursor.data;
    query = query.or(`created_at.lt.${createdAt},and(created_at.eq.${createdAt},id.lt.${id})`);
  }
  const { data, error } = await query;
  if (error) throw new Error(`listing projects failed: ${error.code}`);

  const rows = data.slice(0, PAGE_SIZE);
  const last = rows.at(-1);
  return {
    projects: rows.map((row) => ({
      id: row.id,
      name: row.name,
      createdAt: new Date(row.created_at),
    })),
    nextCursor: data.length > PAGE_SIZE && last ? `${last.created_at}_${last.id}` : null,
  };
}

export type CreateProjectOutcome = 'created' | 'invalid_name' | 'limit_reached' | 'failed';

export async function createProject(
  client: SessionClient,
  orgId: string,
  name: string,
): Promise<CreateProjectOutcome> {
  const { error } = await client.rpc('create_project', { p_org: orgId, p_name: name });
  if (error === null) return 'created';
  if (error.code === CHECK_VIOLATION) return 'invalid_name';
  return error.message === 'project_limit_reached' ? 'limit_reached' : 'failed';
}

/** False when the project is gone or the visitor may not delete it. */
export async function deleteProject(
  client: SessionClient,
  orgId: string,
  projectId: string,
): Promise<boolean> {
  const { data, error } = await client
    .from('projects')
    .delete()
    .eq('org_id', orgId)
    .eq('id', projectId)
    .select('id');
  return error === null && data.length === 1;
}
