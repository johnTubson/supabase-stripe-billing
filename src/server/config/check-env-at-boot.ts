import 'server-only';

import { InvalidServerEnvError } from './parse-server-env';
import { getServerEnv } from './server-env';

/** Exits because Next.js keeps serving 500s, and looks alive, when `register` only throws. */
export function checkEnvAtBoot(): void {
  try {
    getServerEnv();
  } catch (error) {
    if (!(error instanceof InvalidServerEnvError)) throw error;
    console.error(error.message);
    process.exit(1);
  }
}
