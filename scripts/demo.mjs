// Runs the whole app with the failure lab and a local stand-in for Stripe. No Stripe account needed.
//   pnpm demo           development server on port 3000
//   pnpm demo start     production build on port 3100, used by the browser tests
import { spawn } from 'node:child_process';

const command = process.argv[2] ?? 'dev';
if (command !== 'dev' && command !== 'start') throw new Error('Use "dev" or "start".');
const port = command === 'dev' ? 3000 : 3100;

// These win over .env.local, so real Stripe test keys are never used here.
const env = {
  ...process.env,
  APP_URL: `http://localhost:${port}`,
  DEMO_MODE: 'true',
  STRIPE_API_URL: `http://127.0.0.1:${port + 1000}`,
  STRIPE_SECRET_KEY: 'sk_test_local_demo',
  STRIPE_WEBHOOK_SECRET: 'whsec_local_demo',
  // Cloudflare's test key, which always passes. The browser tests answer for Cloudflare.
  ...(command === 'start' && { TURNSTILE_SITE_KEY: '1x00000000000000000000AA' }),
};

const children = [
  ['node', ['test/support/fake-stripe-server.ts']],
  ['node', ['node_modules/next/dist/bin/next', command, '-p', String(port)]],
].map(([file, args]) => spawn(file, args, { env, stdio: 'inherit' }));

function stop() {
  for (const child of children) child.kill();
}
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, stop);
for (const child of children) {
  child.on('exit', (code) => {
    process.exitCode ??= code ?? 0;
    stop();
  });
}
