import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

const status = parseEnv(
  execFileSync('pnpm', ['--silent', 'supabase', 'status', '-o', 'env'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
    timeout: 60_000,
  }),
);

function fromStatus(name) {
  const value = status[name];
  if (!value) throw new Error(`supabase status did not return ${name}. Is the stack running?`);
  return value;
}

const values = {
  NEXT_PUBLIC_SUPABASE_URL: fromStatus('API_URL'),
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: fromStatus('PUBLISHABLE_KEY'),
  SUPABASE_SECRET_KEY: fromStatus('SECRET_KEY'),
  SYNC_SECRET: randomBytes(32).toString('hex'),
  CRON_SECRET: randomBytes(32).toString('hex'),
};

const content = readFileSync('.env.example', 'utf8').replace(/^([A-Z_]+)=.*$/gm, (line, name) =>
  name in values ? `${name}=${values[name]}` : line,
);

try {
  // `wx` keeps an existing file, which may hold real Stripe test keys.
  writeFileSync('.env.local', content, { flag: 'wx', mode: 0o600 });
  console.log('Wrote .env.local');
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
  console.error('.env.local already exists. Delete it first if you want a fresh one.');
  process.exitCode = 1;
}
