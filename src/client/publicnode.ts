// The PublicNode client (roadmap R0.7, Gap 10 decided), browser, keyless: the independent RPC for sale verification.
// It reads lookup tables and account states and simulates; it never sends a transaction. `getMultipleAccounts` is capped
// by the provider at 10 accounts per call (R0.6 review), so reads are chunked. There is no inner retry: the sale flow's
// "fails twice, blocked" rule (sale-check.ts) is the retry, and there is no fallback to a weaker check.
import * as z from 'zod/mini';

import { isAddress } from '@core/address';
import { INDEPENDENT_RPC_ORIGIN, UPSTREAM } from '@core/constants';
import { parseJson, retryAfterMs, sendOnce } from '@core/http';
import type { UpstreamIo } from '@core/io';
import { fromBase64 } from '@core/solana';
import { UpstreamError } from '@core/upstream-error';

const NAME = 'publicnode';

/** An account as the RPC returns it, with the lamports as a bigint and the data decoded. */
export interface RawAccount {
  readonly lamports: bigint;
  readonly owner: string;
  readonly data: Uint8Array;
}

const rawAccount = z.object({ lamports: z.number().check(z.int(), z.nonnegative()), owner: z.string(), data: z.tuple([z.string(), z.literal('base64')]) });
const accountsResult = z.object({ value: z.array(z.nullable(rawAccount)) });
const simulationResult = z.object({
  value: z.object({
    err: z.unknown(),
    unitsConsumed: z.optional(z.number().check(z.int(), z.nonnegative())),
    accounts: z.optional(z.nullable(z.array(z.nullable(rawAccount)))),
  }),
});
const envelope = z.object({ result: z.optional(z.unknown()), error: z.optional(z.object({ code: z.number() })) });

type Account = z.infer<typeof rawAccount>;

function toRaw(account: Account | null): RawAccount | null {
  if (account === null) return null;
  // Lamports above 2^53 cannot be read exactly from a JSON number: refuse, never round.
  if (!Number.isSafeInteger(account.lamports)) throw new UpstreamError(NAME, 'malformed_response');
  return { lamports: BigInt(account.lamports), owner: account.owner, data: fromBase64(account.data[0]) };
}

export interface SimulationOutcome {
  /** `null` when the transaction would succeed. */
  readonly err: unknown;
  readonly unitsConsumed: number | null;
  /** The post-state of the accounts asked for, in the order asked; null for an account that does not exist. */
  readonly accounts: readonly (RawAccount | null)[];
}

export function createPublicNodeClient(options: { readonly io: UpstreamIo; readonly origin?: string }) {
  const { io } = options;
  const origin = options.origin ?? INDEPENDENT_RPC_ORIGIN;

  async function rpc<S extends z.ZodMiniType>(method: string, params: readonly unknown[], schema: S): Promise<z.infer<S>> {
    const raw = await sendOnce(io, NAME, origin, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }, { timeoutMs: UPSTREAM.publicnode.timeoutMs, maxBytes: 8_000_000 });
    io.log({ upstream: NAME, event: 'attempt', status: raw.status });
    if (raw.status === 429) {
      const wait = retryAfterMs(raw.headers, io.clock.now());
      throw new UpstreamError(NAME, 'rate_limited', { status: 429, ...(wait === undefined ? {} : { retryAfterMs: wait }) });
    }
    if (raw.status >= 500) throw new UpstreamError(NAME, 'unavailable', { status: raw.status });
    // A refusal can come as HTTP 403 with a JSON-RPC error object (more than 10 accounts); a plain 401/403 is "forbidden".
    const parsed = (() => {
      try {
        return z.safeParse(envelope, parseJson(NAME, raw.text, raw.status));
      } catch (error) {
        if (raw.status === 401 || raw.status === 403) throw new UpstreamError(NAME, 'forbidden', { status: raw.status });
        throw error;
      }
    })();
    if (!parsed.success) throw new UpstreamError(NAME, raw.status === 401 || raw.status === 403 ? 'forbidden' : 'malformed_response', { status: raw.status });
    const body = parsed;
    // PublicNode answers a refused request (for example more than 10 accounts) with HTTP 403 and a JSON-RPC error object.
    if (body.data.error !== undefined) throw new UpstreamError(NAME, 'rpc_error', { status: raw.status, rpcCode: body.data.error.code });
    if (raw.status === 401 || raw.status === 403) throw new UpstreamError(NAME, 'forbidden', { status: raw.status });
    if (raw.status !== 200) throw new UpstreamError(NAME, 'malformed_response', { status: raw.status });
    const result = z.safeParse(schema, body.data.result);
    if (!result.success) throw new UpstreamError(NAME, 'malformed_response', { status: raw.status });
    return result.data;
  }

  /** Reads accounts in chunks of 10 (the provider's cap), in order, one request at a time. */
  async function getMultipleAccounts(addresses: readonly string[]): Promise<(RawAccount | null)[]> {
    if (!addresses.every((a) => isAddress(a))) throw new UpstreamError(NAME, 'validation');
    const out: (RawAccount | null)[] = [];
    for (let from = 0; from < addresses.length; from += UPSTREAM.publicnode.maxAccountsPerRead) {
      const chunk = addresses.slice(from, from + UPSTREAM.publicnode.maxAccountsPerRead);
      const result = await rpc('getMultipleAccounts', [chunk, { encoding: 'base64', commitment: 'confirmed' }], accountsResult);
      if (result.value.length !== chunk.length) throw new UpstreamError(NAME, 'malformed_response');
      out.push(...result.value.map(toRaw));
    }
    return out;
  }

  /** Simulates an unsigned transaction (`sigVerify` off, recent blockhash replaced) and returns the post-state of `accounts`. */
  async function simulateTransaction(transactionBase64: string, accounts: readonly string[] = []): Promise<SimulationOutcome> {
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(transactionBase64) || !accounts.every((a) => isAddress(a))) throw new UpstreamError(NAME, 'validation');
    const config = { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed', ...(accounts.length > 0 ? { accounts: { addresses: accounts, encoding: 'base64' } } : {}) };
    const result = await rpc('simulateTransaction', [transactionBase64, config], simulationResult);
    const returned = result.value.accounts ?? [];
    if (returned.length !== accounts.length) throw new UpstreamError(NAME, 'malformed_response');
    return { err: result.value.err, unitsConsumed: result.value.unitsConsumed ?? null, accounts: returned.map(toRaw) };
  }

  return { getMultipleAccounts, simulateTransaction };
}

export type PublicNodeClient = ReturnType<typeof createPublicNodeClient>;
