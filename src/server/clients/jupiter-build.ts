// The Jupiter build client (roadmap R0.7), server only: `GET /swap/v2/build` with the server key, built from the typed
// five-field request of R0.6 (no tip, no fee account), the answer validated structurally by the toolkit. What Jupiter
// reports about amounts is returned only as `reported` strings for display: it is never a term of the sale (terms.ts).
import 'server-only';

import { z } from 'zod';

import { isAddress } from '@core/address';
import { tryParseU64 } from '@core/money';
import { UPSTREAM } from '@core/constants';
import { backoffMs, withRetry } from '@core/flow';
import type { UpstreamIo } from '@core/io';
import { JupiterBuildError, jupiterBuildQuery, partsFromJupiterBuild, type JupiterBuildParts } from '@core/solana';
import { UpstreamError } from '@core/upstream-error';

import { parseJson, retryAfterMs, sendOnce } from '@core/http';

const NAME = 'jupiter-build';
const NO_QUOTE_MESSAGE = 'Failed to get quotes';
/** `/order` answers this when there is a market for less than was asked; `/build` is read the same way. */
const TOO_MUCH_MESSAGE = 'Insufficient liquidity';

export interface BuildRequest {
  readonly inputMint: string;
  readonly outputMint: string;
  readonly amount: bigint;
  readonly taker: string;
  readonly slippageBps: number;
}

export type BuildOutcome =
  | {
      readonly kind: 'ok';
      readonly parts: JupiterBuildParts;
      /** The lookup-table ADDRESSES the build names; their contents are read from the chain, never taken from here. */
      readonly tableAddresses: readonly string[];
      /** Display only: what Jupiter says it expects. Never a term of the sale. */
      readonly reported: { readonly inAmount: string; readonly outAmount: string; readonly otherAmountThreshold: string; readonly priceImpactPct: string };
    }
  | { readonly kind: 'no_quote' }
  | { readonly kind: 'too_much' };

const u64String = z.string().refine((s) => tryParseU64(s) !== undefined, { error: 'not a u64' });
const reportedSchema = z.object({
  inAmount: u64String,
  outAmount: u64String,
  otherAmountThreshold: u64String,
  priceImpactPct: z.union([z.string(), z.number()]).transform(String),
  addressesByLookupTableAddress: z.record(z.string(), z.array(z.string())).refine((r) => Object.keys(r).every((k) => isAddress(k)), { error: 'a table address is not an address' }),
});

export function createJupiterBuildClient(options: { readonly apiKey: string; readonly io: UpstreamIo; readonly onAttempt?: () => void }) {
  const { io, apiKey } = options;
  const state = { attempts: 0 };

  async function build(request: BuildRequest): Promise<BuildOutcome> {
    if (!isAddress(request.inputMint) || !isAddress(request.outputMint) || !isAddress(request.taker) || request.amount <= 0n || !Number.isInteger(request.slippageBps) || request.slippageBps < 0 || request.slippageBps > 10_000) {
      throw new UpstreamError(NAME, 'validation');
    }
    const url = `${UPSTREAM.jupiter.origin}/swap/v2/build?${new URLSearchParams(jupiterBuildQuery(request))}`;
    const deadlineAt = io.clock.now() + UPSTREAM.callDeadlineMs;
    return withRetry(io, {
      deadlineAt,
      maxAttempts: 3,
      delayMs: (error, attempt) => {
        if (error.code === 'rate_limited') return attempt <= 2 ? (error.retryAfterMs ?? backoffMs({ attempt, baseMs: 1_000, capMs: 4_000, jitter: UPSTREAM.jitter, random: io.random })) : null;
        if (error.code === 'unavailable' || error.code === 'timeout' || error.code === 'network') return attempt <= 1 ? backoffMs({ attempt, baseMs: 500, capMs: 2_000, jitter: UPSTREAM.jitter, random: io.random }) : null;
        return null;
      },
      onRetry: (error, attempt, waitMs) => io.log({ upstream: NAME, event: 'retry', code: error.code, attempt, waitMs }),
      run: async (attempt): Promise<BuildOutcome> => {
        state.attempts += 1;
        options.onAttempt?.();
        const raw = await sendOnce(io, NAME, url, { method: 'GET', headers: { 'x-api-key': apiKey, accept: 'application/json' } }, { timeoutMs: UPSTREAM.jupiter.timeoutMs, maxBytes: 2_000_000 });
        io.log({ upstream: NAME, event: 'attempt', status: raw.status, attempt });
        if (raw.status === 429) {
          const wait = retryAfterMs(raw.headers, io.clock.now());
          throw new UpstreamError(NAME, 'rate_limited', { status: 429, ...(wait === undefined ? {} : { retryAfterMs: wait }) });
        }
        if (raw.status === 401 || raw.status === 403) throw new UpstreamError(NAME, raw.status === 401 ? 'unauthorized' : 'forbidden', { status: raw.status });
        if (raw.status >= 500) throw new UpstreamError(NAME, 'unavailable', { status: raw.status });
        const json = parseJson(NAME, raw.text, raw.status);
        if (raw.status === 400) {
          // Only these exact answers are verdicts ("no route or not tradable", never told apart; "not this much"). Any other 400 is an error.
          const said = typeof json === 'object' && json !== null ? (json as { error?: unknown }).error : undefined;
          if (said === NO_QUOTE_MESSAGE) return { kind: 'no_quote' };
          if (said === TOO_MUCH_MESSAGE) return { kind: 'too_much' };
          throw new UpstreamError(NAME, 'validation', { status: 400 });
        }
        if (raw.status !== 200) throw new UpstreamError(NAME, 'malformed_response', { status: raw.status });
        const reported = reportedSchema.safeParse(json);
        if (!reported.success) throw new UpstreamError(NAME, 'malformed_response', { status: 200 });
        let parts: JupiterBuildParts;
        try {
          parts = partsFromJupiterBuild(json);
        } catch (error) {
          if (error instanceof JupiterBuildError) throw new UpstreamError(NAME, 'malformed_response', { status: 200 });
          throw error;
        }
        const { addressesByLookupTableAddress, ...display } = reported.data;
        return { kind: 'ok', parts, tableAddresses: Object.keys(addressesByLookupTableAddress), reported: display };
      },
    });
  }

  return { build, attempts: () => state.attempts };
}

export type JupiterBuildClient = ReturnType<typeof createJupiterBuildClient>;
