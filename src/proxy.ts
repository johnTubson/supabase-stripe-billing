import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';

import { getServerEnv } from '@/server/config/server-env';

/**
 * Pages cannot set cookies, so an expired session is refreshed here first. This is not the access
 * check: every query runs under row level security.
 */
export async function proxy(request: NextRequest): Promise<NextResponse> {
  const env = getServerEnv();
  let response = NextResponse.next({ request });
  const client = createServerClient(
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    {
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll: (changed, headers) => {
          for (const { name, value } of changed) request.cookies.set(name, value);
          response = NextResponse.next({ request });
          for (const { name, value, options } of changed)
            response.cookies.set(name, value, options);
          for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);
        },
      },
    },
  );
  const { data } = await client.auth.getClaims();
  if (data === null) return NextResponse.redirect(new URL('/', request.url));
  return response;
}

export const config = { matcher: ['/app/:path*', '/billing/:path*'] };
