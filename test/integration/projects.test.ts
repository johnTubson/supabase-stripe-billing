import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createProject, deleteProject, listProjects } from '@/server/orgs/projects';

import { cleanUp, createFreeTeam, createUser, service, type TestUser } from './supabase';

let owner: TestUser;
let orgId: string;

beforeAll(async () => {
  owner = await createUser();
  orgId = await createFreeTeam(owner);
});
afterAll(cleanUp);

describe('projects', () => {
  it('reports a bad name and the plan limit as different problems', async () => {
    expect(await createProject(owner.client, orgId, '  ')).toBe('invalid_name');
    for (const name of ['One', 'Two', 'Three']) {
      expect(await createProject(owner.client, orgId, name)).toBe('created');
    }
    expect(await createProject(owner.client, orgId, 'Four')).toBe('limit_reached');
  });

  it('pages through rows created at the same instant without losing or repeating any', async () => {
    const team = await createFreeTeam(owner);
    const rows = Array.from({ length: 45 }, (_row, index) => ({
      org_id: team,
      name: `Project ${index}`,
      created_at: '2026-12-01T10:00:00.123456Z',
    }));
    await service.from('projects').insert(rows).throwOnError();

    const sizes: number[] = [];
    const seen = new Set<string>();
    let cursor: string | null = null;
    do {
      const page = await listProjects(owner.client, team, cursor ?? undefined);
      sizes.push(page.projects.length);
      for (const { id } of page.projects) seen.add(id);
      cursor = page.nextCursor;
    } while (cursor !== null);
    expect(sizes).toEqual([20, 20, 5]);
    expect(seen.size).toBe(45);
  });

  it('falls back to the first page when the cursor is not one', async () => {
    const page = await listProjects(owner.client, orgId, 'x,id.not.is.null)_nonsense');
    expect(page.projects).toHaveLength(3);
  });

  it('lets nobody outside the team list or delete its projects', async () => {
    const stranger = await createUser();
    const { projects } = await listProjects(owner.client, orgId);
    expect((await listProjects(stranger.client, orgId)).projects).toEqual([]);
    expect(await deleteProject(stranger.client, orgId, projects[0]?.id ?? '')).toBe(false);
    expect((await listProjects(owner.client, orgId)).projects).toHaveLength(3);
  });
});
