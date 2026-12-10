// `pnpm ops:usage` (roadmap R6.2): reads the CoinGecko key's usage and prints it, warning at 50 % and 80 % of the monthly quota.
// ONE request (GET /api/v3/key), no retry: a retry would spend a second. The key is read by name from the environment (run through
// `node --env-file=...`, as the package script does) and is never printed; every failure is a fixed sentence.
// Exit codes: 0 below 50 %, 1 from 50 %, 2 from 80 %, 3 if the usage could not be read.
// Helius and Jupiter show usage in their dashboards only: the steps are in planning/R62_OPS.md (the lines at the end say so).
import { pathToFileURL } from 'node:url';

import { parseKeyUsage, report } from '../lib/usage.mjs';

const ORIGIN = 'https://pro-api.coingecko.com';
const PATH = '/api/v3/key';

/** Reads the usage once and returns what to print and the exit code. `fetchImpl` and `key` are injected for the test. */
export async function run({ key, fetchImpl = fetch }) {
  if (!key) return { lines: ['COINGECKO_API_KEY is not set (run with node --env-file).'], code: 3 };
  let response;
  try {
    response = await fetchImpl(`${ORIGIN}${PATH}`, { headers: { 'x-cg-pro-api-key': key, accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
  } catch {
    return { lines: ['CoinGecko could not be reached.'], code: 3 };
  }
  if (response.status !== 200) return { lines: [`CoinGecko answered HTTP ${response.status} for the usage request.`], code: 3 };
  let body;
  try {
    body = await response.json();
  } catch {
    return { lines: ['CoinGecko answered something that is not JSON.'], code: 3 };
  }
  const usage = parseKeyUsage(body);
  if (usage === null) return { lines: ['CoinGecko’s usage answer is not the documented one; no figure is guessed.'], code: 3 };
  const { lines, code } = report(usage);
  return {
    lines: [...lines, 'Helius and Jupiter: dashboard only. Steps and alert thresholds: planning/R62_OPS.md.'],
    code,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { lines, code } = await run({ key: process.env.COINGECKO_API_KEY });
  for (const line of lines) console.log(line);
  process.exitCode = code;
}
