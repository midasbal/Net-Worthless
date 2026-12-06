// Startup check, called from src/instrumentation.ts in the Node.js runtime only.
import 'server-only';

import { EnvError, serverEnv } from './env';

/** Stops the process with a message naming the offending variables (never their values) when the environment is invalid. */
export function assertServerEnvAtStartup(): void {
  try {
    serverEnv();
  } catch (error) {
    if (!(error instanceof EnvError)) throw error;
    console.error(error.message);
    process.exit(1);
  }
}
