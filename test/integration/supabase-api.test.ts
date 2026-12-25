import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { parseServerEnv } from '@/server/config/parse-server-env';

const env = parseServerEnv(process.env);

function get(path: string, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(new URL(path, env.NEXT_PUBLIC_SUPABASE_URL), {
    headers: { apikey: env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, ...headers },
    signal: AbortSignal.timeout(10_000),
  });
}

describe('local Supabase', () => {
  it('has a healthy auth service', async () => {
    expect((await get('/auth/v1/health')).status).toBe(200);
  });

  it.each([
    ['publishable', env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY],
    ['secret', env.SUPABASE_SECRET_KEY],
  ])('does not expose the private schema to the %s key', async (_name, apikey) => {
    const response = await get('/rest/v1/sync_queue', { apikey, 'Accept-Profile': 'private' });
    const body = z.object({ code: z.string() }).parse(await response.json());

    expect(response.status).toBe(406);
    expect(body.code).toBe('PGRST106');
  });
});
