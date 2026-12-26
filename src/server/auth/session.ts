import 'server-only';

import { createServerClient } from '@supabase/ssr';
import type { SupabaseClient } from '@supabase/supabase-js';
import { io } from 'next/cache';
import { cookies } from 'next/headers';

import { getServerEnv } from '@/server/config/server-env';
import type { Database } from '@/server/db/database.types';

type SessionClient = SupabaseClient<Database>;

async function connect(canSetCookies: boolean): Promise<SessionClient> {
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
export async function getPageClient(): Promise<SessionClient> {
  // The client reads the clock to check for an expired session, which prerendering does not allow.
  await io();
  return connect(false);
}

/** Null when signed out. For route handlers: it may refresh the session cookie. */
export async function getUserId(): Promise<string | null> {
  const client = await connect(true);
  // getClaims checks the token's signature. getSession would trust whatever the cookie says.
  const { data, error } = await client.auth.getClaims();
  return error || data === null ? null : data.claims.sub;
}
