// The Helius client (roadmap R0.7), server only. The key can travel only as a URL query parameter (A10), so the URL is
// built at call time, used once and never stored, logged or put in an error: every error is a typed code with fixed words.
// Only the methods of amendment A2 can be called; every answer is validated; 429 and 5xx are retried with backoff inside
// a deadline, except `sendTransaction`, which retries 429 only (a timed-out send may have landed).
import 'server-only';

import { z } from 'zod';

import { isAddress, isSignature } from '@core/address';
import { RPC_METHOD_ALLOWLIST, UPSTREAM } from '@core/constants';
import { U64_MAX } from '@core/money';
import { backoffMs, createTokenBucket, withRetry } from '@core/flow';
import type { UpstreamIo } from '@core/io';
import { UpstreamError } from '@core/upstream-error';

import { parseJsonExact, retryAfterMs, sendOnce } from '@core/http';
import { HELIUS_ORIGIN } from '../upstream-origins';

const NAME = 'helius';
const MAX_BYTES = 8_000_000;

export type HeliusMethod = (typeof RPC_METHOD_ALLOWLIST)[number];

const address = z.string().refine((s) => isAddress(s), { error: 'not an address' });
const context = z.object({ slot: z.number().int().nonnegative() });
/**
 * Lamports and other u64 numbers that arrive as JSON numbers (roadmap R1.1, GAP-13). `parseJsonExact` turns an integer above 2^53 into
 * a bigint from the literal text; if the runtime cannot do that, an unsafe number stays a double and becomes `null` here (unknown), so
 * nothing downstream ever computes with an inexact value.
 */
const lamports = z
  .union([z.bigint().refine((v) => v >= 0n && v <= U64_MAX, { error: 'not a u64' }), z.number().nonnegative().refine((v) => Number.isInteger(v), { error: 'not an integer' })])
  .transform((v): bigint | null => (typeof v === 'bigint' ? v : Number.isSafeInteger(v) ? BigInt(v) : null));

const base64Data = z.tuple([z.string().regex(/^[A-Za-z0-9+/]*={0,2}$/), z.literal('base64')]);
const rpcAccount = z.object({ lamports, owner: address, data: base64Data, executable: z.boolean() });
const rawTokenAccount = z.object({ pubkey: address, account: rpcAccount });
const transactionError = z.unknown();

/** The result schema of each allowlisted method, written from the recorded answers (test/fixtures/helius, solana-rpc). */
const RESULTS = {
  // R1.1: one page of a wallet's token accounts for one program, base64 (decoded by our own codecs, never trusted from the RPC).
  getTokenAccountsByOwnerV2: z.object({ context, value: z.object({ accounts: z.array(rawTokenAccount), paginationKey: z.string().nullable() }) }),
  getBalance: z.object({ context, value: lamports }),
  simulateTransaction: z.object({
    context,
    value: z.object({
      err: transactionError,
      logs: z.array(z.string()).nullable().optional(),
      unitsConsumed: z.number().int().nonnegative().optional(),
      accounts: z.array(rpcAccount.nullable()).nullable().optional(),
    }),
  }),
  sendTransaction: z.string().refine((s) => isSignature(s), { error: 'not a signature' }),
  getSignatureStatuses: z.object({
    context,
    value: z.array(z.object({ slot: z.number().int().nonnegative(), confirmations: z.number().int().nonnegative().nullable(), err: transactionError, confirmationStatus: z.enum(['processed', 'confirmed', 'finalized']).nullable().optional() }).nullable()),
  }),
  getLatestBlockhash: z.object({ context, value: z.object({ blockhash: address, lastValidBlockHeight: z.number().int().nonnegative() }) }),
  getBlockHeight: z.number().int().nonnegative(),
  getTransaction: z
    .object({
      slot: z.number().int().nonnegative(),
      blockTime: z.number().int().nullable().optional(),
      meta: z.object({ err: transactionError, fee: z.number().int().nonnegative(), preBalances: z.array(lamports), postBalances: z.array(lamports) }).loose().nullable(),
    })
    .loose()
    .nullable(),
  getMultipleAccounts: z.object({ context, value: z.array(rpcAccount.nullable()) }),
  getPriorityFeeEstimate: z.looseObject({ priorityFeeEstimate: z.number().nonnegative().optional() }),
} as const satisfies Partial<Record<HeliusMethod, z.ZodType>>;

/** Methods that have a schema. `getTokenAccountsByOwner` (V1) stays on the SPEC 10 allowlist and is not callable: R1.1 reads through V2. */
export type HeliusReadMethod = keyof typeof RESULTS;
export type HeliusResult<M extends HeliusReadMethod> = z.output<(typeof RESULTS)[M]>;

const envelope = z.object({ result: z.unknown().optional(), error: z.object({ code: z.number().int() }).loose().optional() }).loose();

export interface HeliusOptions {
  readonly apiKey: string;
  readonly io: UpstreamIo;
  readonly onAttempt?: () => void;
  /**
   * Whether to read u64 JSON numbers exactly from their text (default: when the runtime can). Setting it to `false` is the safe direction:
   * a number above 2^53 is then unknown (`null`), as it would be on a runtime without `JSON.parse` source access. Used by the tests of that fallback.
   */
  readonly exactNumbers?: boolean;
}

export function createHeliusClient(options: HeliusOptions) {
  const { io, apiKey } = options;
  const reads = createTokenBucket(io, { perSecond: UPSTREAM.helius.perSecond, burst: UPSTREAM.helius.perSecond });
  const sends = createTokenBucket(io, { perSecond: UPSTREAM.helius.sendPerSecond, burst: 1 });
  const state = { attempts: 0 };

  async function call<M extends HeliusReadMethod>(method: M, params: readonly unknown[]): Promise<HeliusResult<M>> {
    // Not on the allowlist, or on it without a schema (getTokenAccountsByOwner, replaced by V2 in R1.1): refused before anything is sent.
    const schema = (RESULTS as Partial<Record<string, z.ZodType>>)[method];
    if (!(RPC_METHOD_ALLOWLIST as readonly string[]).includes(method) || schema === undefined) throw new UpstreamError(NAME, 'method_not_allowed');
    const isSend = method === 'sendTransaction';
    const bucket = isSend ? sends : reads;
    const deadlineAt = io.clock.now() + UPSTREAM.callDeadlineMs;
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method, params });
    return withRetry(io, {
      deadlineAt,
      maxAttempts: UPSTREAM.helius.maxAttempts,
      delayMs: (error, attempt) => {
        const retriable = error.code === 'rate_limited' || (!isSend && (error.code === 'unavailable' || error.code === 'timeout' || error.code === 'network'));
        return retriable ? (error.retryAfterMs ?? backoffMs({ attempt, baseMs: UPSTREAM.helius.baseMs, capMs: UPSTREAM.helius.capMs, jitter: UPSTREAM.jitter, random: io.random })) : null;
      },
      onRetry: (error, attempt, waitMs) => io.log({ upstream: NAME, event: 'retry', code: error.code, attempt, waitMs }),
      run: async (attempt) => {
        if (!(await bucket.acquire(deadlineAt))) throw new UpstreamError(NAME, 'rate_limited');
        state.attempts += 1;
        options.onAttempt?.();
        // The only place the key is put into a URL. The URL is a local, handed to fetch and dropped.
        const raw = await sendOnce(io, NAME, `${HELIUS_ORIGIN}/?api-key=${apiKey}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body }, { timeoutMs: UPSTREAM.helius.timeoutMs, maxBytes: MAX_BYTES });
        io.log({ upstream: NAME, event: 'attempt', status: raw.status, attempt });
        if (raw.status === 429) throw new UpstreamError(NAME, 'rate_limited', { status: 429, ...optional(retryAfterMs(raw.headers, io.clock.now())) });
        if (raw.status === 401 || raw.status === 403) throw new UpstreamError(NAME, raw.status === 401 ? 'unauthorized' : 'forbidden', { status: raw.status });
        if (raw.status >= 500) throw new UpstreamError(NAME, 'unavailable', { status: raw.status });
        const json = parseJsonExact(NAME, raw.text, raw.status, options.exactNumbers === undefined ? {} : { sourceAccess: options.exactNumbers });
        const wrapper = envelope.safeParse(json);
        if (!wrapper.success) throw new UpstreamError(NAME, 'malformed_response', { status: raw.status });
        if (wrapper.data.error !== undefined) throw new UpstreamError(NAME, 'rpc_error', { status: raw.status, rpcCode: wrapper.data.error.code });
        if (raw.status !== 200) throw new UpstreamError(NAME, raw.status === 400 ? 'validation' : 'malformed_response', { status: raw.status });
        const parsed = schema.safeParse(wrapper.data.result);
        if (!parsed.success) throw new UpstreamError(NAME, 'malformed_response', { status: raw.status });
        return parsed.data as HeliusResult<M>;
      },
    });
  }

  return {
    call,
    attempts: () => state.attempts,
  };
}

const optional = (ms: number | undefined): { retryAfterMs?: number } => (ms === undefined ? {} : { retryAfterMs: ms });

export type HeliusClient = ReturnType<typeof createHeliusClient>;
