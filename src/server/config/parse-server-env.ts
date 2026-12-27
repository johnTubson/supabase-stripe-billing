import { z } from 'zod';

const LOCAL_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1']);

const webUrl = z.url({ protocol: /^https?$/, error: 'must be an http(s) URL' }).refine(
  (value) => {
    const url = URL.parse(value);
    return url !== null && (url.protocol === 'https:' || LOCAL_HOSTS.has(url.hostname));
  },
  { error: 'must use https unless it points at localhost' },
);

function matching(pattern: RegExp, description: string): z.ZodString {
  return z.string({ error: 'is missing' }).regex(pattern, { error: description });
}

const sharedSecret = z
  .string({ error: 'is missing' })
  .min(32, { error: 'must be at least 32 characters' });

const serverEnvSchema = z
  .object({
    NEXT_PUBLIC_SUPABASE_URL: webUrl,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: matching(
      /^sb_publishable_\S+$/,
      'must start with sb_publishable_',
    ),
    SUPABASE_SECRET_KEY: matching(/^sb_secret_\S+$/, 'must start with sb_secret_'),
    STRIPE_SECRET_KEY: matching(
      /^(sk|rk)_test_\S+$/,
      'must be a test-mode key (sk_test_ or rk_test_)',
    ),
    STRIPE_WEBHOOK_SECRET: matching(/^whsec_\S+$/, 'must start with whsec_'),
    SYNC_SECRET: sharedSecret,
    CRON_SECRET: sharedSecret,
    DEMO_MODE: z
      .enum(['true', 'false'], { error: 'must be "true" or "false"' })
      .default('false')
      .transform((value) => value === 'true'),
    APP_URL: webUrl,
    // Only the public half. Supabase holds the secret one and checks every guest sign-in with it.
    TURNSTILE_SITE_KEY: matching(/^\dx\S+$/, 'must be a Turnstile site key').optional(),
    // Points the SDK at the stand-in from `pnpm demo`. Never at another host: requests carry the key.
    STRIPE_API_URL: webUrl
      .refine((value) => LOCAL_HOSTS.has(URL.parse(value)?.hostname ?? ''), {
        error: 'may only point at localhost',
      })
      .optional(),
  })
  .refine((env) => env.SYNC_SECRET !== env.CRON_SECRET, {
    path: ['CRON_SECRET'],
    error: 'must be different from SYNC_SECRET',
  })
  .refine(
    (env) =>
      !env.DEMO_MODE ||
      env.TURNSTILE_SITE_KEY !== undefined ||
      LOCAL_HOSTS.has(URL.parse(env.APP_URL)?.hostname ?? ''),
    { path: ['TURNSTILE_SITE_KEY'], error: 'is required for a public demo' },
  )
  .readonly();

export type ServerEnv = z.infer<typeof serverEnvSchema>;

export class InvalidServerEnvError extends Error {
  override readonly name = 'InvalidServerEnvError';

  constructor(readonly problems: readonly string[]) {
    super(`Invalid server environment:\n${problems.map((problem) => `  - ${problem}`).join('\n')}`);
  }
}

/** Errors name the variable and the rule, never the value, because this text ends up in logs. */
export function parseServerEnv(source: Readonly<Record<string, string | undefined>>): ServerEnv {
  const result = serverEnvSchema.safeParse(source);
  if (result.success) return result.data;

  throw new InvalidServerEnvError(
    result.error.issues.map((issue) => `${issue.path.join('.')} ${issue.message}`),
  );
}
