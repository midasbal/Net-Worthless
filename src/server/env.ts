// Server environment (roadmap R0.3). Validated once; a missing or malformed variable stops startup and the message
// names the variable only, never a value. This is the only file in the product that reads `process.env`.
import 'server-only';

import { z } from 'zod';

const key = z
  .string({ error: 'is not set' })
  .min(1, { error: 'is empty' })
  .regex(/^\S+$/, { error: 'must not contain whitespace' });

// Redeploy-only manual override (SPEC 11): Vercel applies environment changes to new deployments only.
// Unset or empty means off.
const override = z
  .enum(['', 'true', 'false', '1', '0'], { error: 'must be true, false, 1 or 0' })
  .optional()
  .transform((value) => value === 'true' || value === '1');

const schema = z.object({
  COINGECKO_API_KEY: key,
  HELIUS_API_KEY: key,
  JUPITER_API_KEY: key,
  COINGECKO_FORCE_UNAVAILABLE: override,
});

export interface ServerEnv {
  readonly coingeckoApiKey: string;
  readonly heliusApiKey: string;
  readonly jupiterApiKey: string;
  /** Manual override: serve `coingecko_unavailable`. Takes effect only on a new deployment. */
  readonly coingeckoForceUnavailable: boolean;
}

export class EnvError extends Error {
  readonly variables: readonly string[];
  constructor(problems: readonly { variable: string; problem: string }[]) {
    super(`Invalid server environment: ${problems.map((p) => `${p.variable} ${p.problem}`).join('; ')}`);
    this.name = 'EnvError';
    this.variables = problems.map((p) => p.variable);
  }
}

/** Pure: validates the given variables. Messages carry variable names and problems, never values. */
export function parseServerEnv(source: Readonly<Record<string, string | undefined>>): ServerEnv {
  const result = schema.safeParse(source);
  if (!result.success) {
    const first = new Map<string, string>();
    for (const issue of result.error.issues) {
      const variable = String(issue.path[0] ?? 'environment');
      if (!first.has(variable)) first.set(variable, issue.message);
    }
    throw new EnvError([...first].map(([variable, problem]) => ({ variable, problem })));
  }
  const env = result.data;
  return {
    coingeckoApiKey: env.COINGECKO_API_KEY,
    heliusApiKey: env.HELIUS_API_KEY,
    jupiterApiKey: env.JUPITER_API_KEY,
    coingeckoForceUnavailable: env.COINGECKO_FORCE_UNAVAILABLE,
  };
}

let cached: ServerEnv | undefined;

/** Validated environment of this process, read once. Called at startup (src/instrumentation.ts) and by clients. */
export function serverEnv(): ServerEnv {
  cached ??= parseServerEnv(process.env);
  return cached;
}
