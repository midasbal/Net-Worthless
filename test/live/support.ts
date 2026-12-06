// Helpers for the live suite (test:live). Keys are read by name from the environment inside these functions only,
// every request is counted against the R0.6 budget, and every error message is redacted before it can be shown.
import { capture, pickHeaders, responseBlock, spend } from '../../scripts/lib/fixture-io.mjs';
import { redact } from '../../scripts/lib/secrets.mjs';

export { capture, pickHeaders, responseBlock };

export interface HttpResult {
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly text: string;
  readonly json: unknown;
}

async function request(budget: string, url: string, init: RequestInit): Promise<HttpResult> {
  spend(budget);
  try {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(60_000) });
    const text = redact(await res.text());
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    return { status: res.status, headers: pickHeaders(res.headers), text, json };
  } catch (error) {
    throw new Error(redact(String(error instanceof Error ? error.message : error)));
  }
}

const requireKey = (name: 'HELIUS_API_KEY' | 'JUPITER_API_KEY'): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
};

/** JSON-RPC to Helius. The key sits in the URL, so the URL is built here, used once and never returned or logged. */
export function helius(body: unknown): Promise<HttpResult> {
  return request('helius:r06', `https://mainnet.helius-rpc.com/?api-key=${requireKey('HELIUS_API_KEY')}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}
