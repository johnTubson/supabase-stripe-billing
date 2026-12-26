'use server';

import { refresh } from 'next/cache';
import { z } from 'zod';

import { getActionClient } from '@/server/auth/session';
import { createProject, deleteProject, type CreateProjectOutcome } from '@/server/orgs/projects';

const createSchema = z.object({ org: z.uuid(), name: z.string().trim() });
const deleteSchema = z.object({ org: z.uuid(), id: z.uuid() });

const MESSAGES = {
  created: null,
  invalid_name: 'Enter a name of up to 80 characters.',
  limit_reached: 'This team is at its limit. Delete a project or upgrade to Pro.',
  failed: 'The project was not created. Reload the page and try again.',
} as const satisfies Record<CreateProjectOutcome, string | null>;

// Row level security and create_project decide what is allowed. These only pass the request on.

export async function submitProject(_previous: unknown, form: FormData): Promise<string | null> {
  const input = createSchema.safeParse(Object.fromEntries(form));
  if (!input.success) return MESSAGES.failed;
  const { org, name } = input.data;
  const outcome = await createProject(await getActionClient(), org, name);
  if (outcome === 'created') refresh();
  return MESSAGES[outcome];
}

export async function submitDeletion(_previous: unknown, form: FormData): Promise<string | null> {
  const input = deleteSchema.safeParse(Object.fromEntries(form));
  if (!input.success) return 'Not deleted. Reload the page.';
  const deleted = await deleteProject(await getActionClient(), input.data.org, input.data.id);
  if (!deleted) return 'Not deleted. Reload the page.';
  refresh();
  return null;
}
