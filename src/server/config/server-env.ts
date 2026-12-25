import 'server-only';

import { parseServerEnv, type ServerEnv } from './parse-server-env';

let cached: ServerEnv | undefined;

/** Lazy so that `next build` works without runtime secrets; `checkEnvAtBoot` calls it on startup. */
export function getServerEnv(): ServerEnv {
  cached ??= parseServerEnv(process.env);
  return cached;
}
