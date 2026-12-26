import 'server-only';

import { createServerClient } from '@supabase/ssr';
import type { SupabaseClient } from '@supabase/supabase-js';
import { io } from 'next/cache';
import { cookies } from 'next/headers';

import { getServerEnv } from '@/server/config/server-env';
import type { Database } from '@/server/db/database.types';

export type SessionClient = SupabaseClient<Database>;

async function connect(canSetCookies: boolean): Promise<SessionClient> {
  // The client reads the clock to check for an expired session, which prerendering does not allow.
  await io();
  const env = getServerEnv();
  const store = await cookies();
  return createServerClient<Database>(
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    {
      cookies: {
        getAll: () => store.getAll(),
        setAll: (changed) => {
          if (!canSetCookies) return;
          for (const { name, value, options } of changed) store.set(name, value, options);
        },
      },
    },
  );
}

/** Acts as the visitor, so row level security applies. For pages, which cannot set cookies. */
export function getPageClient(): Promise<SessionClient> {
  return connect(false);
}

/** Acts as the visitor. For server actions and route handlers, which can set cookies. */
export function getActionClient(): Promise<SessionClient> {
  return connect(true);
}

/** Null when signed out. For server actions and route handlers. */
export async function getUserId(): Promise<string | null> {
  const client = await getActionClient();
  // getClaims checks the token's signature. getSession would trust whatever the cookie says.
  const { data, error } = await client.auth.getClaims();
  return error || data === null ? null : data.claims.sub;
}
