import { describe, expect, it } from 'vitest';

import { InvalidServerEnvError, parseServerEnv } from '@/server/config/parse-server-env';

const valid = {
  NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321',
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_example',
  SUPABASE_SECRET_KEY: 'sb_secret_example',
  STRIPE_SECRET_KEY: 'sk_test_example',
  STRIPE_WEBHOOK_SECRET: 'whsec_example',
  SYNC_SECRET: 's'.repeat(32),
  CRON_SECRET: 'c'.repeat(32),
  APP_URL: 'https://billing.example.com',
} as const;

function problemsFor(overrides: Record<string, string | undefined>): readonly string[] {
  try {
    parseServerEnv({ ...valid, ...overrides });
  } catch (error) {
    if (error instanceof InvalidServerEnvError) return error.problems;
    throw error;
  }
  return [];
}

describe('parseServerEnv', () => {
  it('accepts a valid environment and keeps demo mode off by default', () => {
    expect(parseServerEnv(valid)).toEqual({ ...valid, DEMO_MODE: false });
  });

  it.each([
    ['true', true],
    ['false', false],
  ])('reads DEMO_MODE=%s as %s', (value, expected) => {
    const env = { ...valid, DEMO_MODE: value, TURNSTILE_SITE_KEY: '0xexample' };
    expect(parseServerEnv(env).DEMO_MODE).toBe(expected);
  });

  it.each(['1', 'TRUE', 'yes', ''])('rejects DEMO_MODE=%j instead of guessing', (value) => {
    expect(problemsFor({ DEMO_MODE: value })).toEqual(['DEMO_MODE must be "true" or "false"']);
  });

  it('refuses a public demo without a Turnstile key, and allows it on localhost', () => {
    expect(problemsFor({ DEMO_MODE: 'true' })).toEqual([
      'TURNSTILE_SITE_KEY is required for a public demo',
    ]);
    expect(problemsFor({ DEMO_MODE: 'true', APP_URL: 'http://localhost:3000' })).toEqual([]);
  });

  it('accepts a restricted test key', () => {
    expect(problemsFor({ STRIPE_SECRET_KEY: 'rk_test_example' })).toEqual([]);
  });

  it.each(['sk_live_example', 'rk_live_example', 'pk_test_example', ' sk_test_example', ''])(
    'refuses the Stripe key %j',
    (key) => {
      expect(problemsFor({ STRIPE_SECRET_KEY: key })).toEqual([
        'STRIPE_SECRET_KEY must be a test-mode key (sk_test_ or rk_test_)',
      ]);
    },
  );

  it('refuses a Supabase secret key in the browser-visible variable', () => {
    expect(problemsFor({ NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_secret_example' })).toEqual([
      'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY must start with sb_publishable_',
    ]);
  });

  it('refuses short secrets and one secret used for both jobs', () => {
    expect(problemsFor({ SYNC_SECRET: 's'.repeat(31) })).toEqual([
      'SYNC_SECRET must be at least 32 characters',
    ]);
    expect(problemsFor({ CRON_SECRET: valid.SYNC_SECRET })).toEqual([
      'CRON_SECRET must be different from SYNC_SECRET',
    ]);
  });

  it('refuses plain http away from localhost', () => {
    expect(problemsFor({ APP_URL: 'http://billing.example.com' })).toEqual([
      'APP_URL must use https unless it points at localhost',
    ]);
  });

  it('lets the Stripe API move to localhost only, because requests carry the key', () => {
    expect(problemsFor({ STRIPE_API_URL: 'http://localhost:4000' })).toEqual([]);
    expect(problemsFor({ STRIPE_API_URL: 'https://stripe.example.com' })).toEqual([
      'STRIPE_API_URL may only point at localhost',
    ]);
  });

  it('names every missing variable at once', () => {
    const required = Object.keys(valid);
    const problems = problemsFor(Object.fromEntries(required.map((name) => [name, undefined])));
    expect(problems.map((problem) => problem.split(' ')[0]).sort()).toEqual(required.sort());
  });

  it('never repeats a rejected value in the error', () => {
    const problems = problemsFor({ STRIPE_SECRET_KEY: 'sk_live_do_not_print_me' });
    expect(problems).toHaveLength(1);
    expect(new InvalidServerEnvError(problems).message).not.toContain('do_not_print_me');
  });
});
