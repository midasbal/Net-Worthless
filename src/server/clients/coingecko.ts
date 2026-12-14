// The CoinGecko client (roadmap R0.7), server only: Pro base URL and key header, the endpoints of SPEC 5 and nothing else,
// zod schemas from the recorded fixtures, timeouts, bounded retries, a per-instance limiter, single-flight, the circuit
// breaker of SPEC 11 and the manual override. See planning/R07_DESIGN.md for the policy.
import 'server-only';

import { isMint } from '@core/address';
import { classifyCoinGeckoResponse, createBreaker, type Breaker } from '@core/breaker';
import { COIN_INDEX, HACKATHON_KEY_ENDS_AT_MS, MINT_LIST_MAX, REFERENCE_PRICE_IDS, UPSTREAM } from '@core/constants';
import { backoffMs, createSingleFlight, createTokenBucket, withRetry } from '@core/flow';
import type { UpstreamIo } from '@core/io';
import { SOL_MINT } from '@core/sellable';
import { UpstreamError, type UpstreamErrorCode } from '@core/upstream-error';

import { coinListSchema, ohlcvSchema, solPriceSchema, tokenInfoSchema, tokenPoolsSchema, tokensMultiSchemaFor } from './coingecko-schemas';
import { parseJson, retryAfterMs, sendOnce } from '@core/http';
import { COINGECKO_API } from '../upstream-origins';

const UPSTREAM_NAME = 'coingecko';
const MAX_BYTES = 6_000_000;
const MULTI_MAX = MINT_LIST_MAX.tokensMulti;
const POOL_SORT = 'h24_volume_usd_liquidity_desc';

export interface CoinGeckoOptions {
  readonly apiKey: string;
  readonly io: UpstreamIo;
  /** The manual override (COINGECKO_FORCE_UNAVAILABLE): every call fails fast, nothing is sent. */
  readonly forceUnavailable?: boolean;
  /** Called once per HTTP attempt (budgets, per-request counters). */
  readonly onAttempt?: () => void;
}

type Schema<T> = { safeParse: (input: unknown) => { success: true; data: T } | { success: false } };

export function createCoinGeckoClient(options: CoinGeckoOptions) {
  const { io, apiKey } = options;
  const breaker: Breaker = createBreaker(io);
  const limiter = createTokenBucket(io, { perSecond: UPSTREAM.coingecko.perMinute / 60, burst: UPSTREAM.coingecko.burst });
  const singleFlight = createSingleFlight();
  const state = { attempts: 0 };

  function delayFor(error: UpstreamError, attempt: number): number | null {
    if (error.code === 'rate_limited') return attempt <= 2 ? (error.retryAfterMs ?? backoffMs({ attempt, baseMs: 1_000, capMs: 8_000, jitter: UPSTREAM.jitter, random: io.random })) : null;
    if (error.code === 'unavailable' || error.code === 'timeout' || error.code === 'network') return attempt <= 1 ? backoffMs({ attempt, baseMs: 1_000, capMs: 8_000, jitter: UPSTREAM.jitter, random: io.random }) : null;
    return null;
  }

  /** One logical call: attempts with retries, no breaker logic. */
  async function fetchJson<T>(path: string, query: Record<string, string>, schema: Schema<T>, isProbe: boolean, maxBytes: number = MAX_BYTES): Promise<T> {
    const url = `${COINGECKO_API.origin}${COINGECKO_API.basePath}${path}${Object.keys(query).length > 0 ? `?${new URLSearchParams(query)}` : ''}`;
    const deadlineAt = io.clock.now() + UPSTREAM.callDeadlineMs;
    return withRetry(io, {
      deadlineAt,
      maxAttempts: 3,
      delayMs: delayFor,
      onRetry: (error, attempt, waitMs) => io.log({ upstream: UPSTREAM_NAME, event: 'retry', code: error.code, attempt, waitMs }),
      run: async (attempt) => {
        if (!(await limiter.acquire(deadlineAt))) throw new UpstreamError(UPSTREAM_NAME, 'rate_limited');
        state.attempts += 1;
        options.onAttempt?.();
        const raw = await sendOnce(io, UPSTREAM_NAME, url, { method: 'GET', headers: { 'x-cg-pro-api-key': apiKey, accept: 'application/json' } }, { timeoutMs: UPSTREAM.coingecko.timeoutMs, maxBytes });
        const body = raw.text.length > 0 ? parseOptionalJson(raw.text) : undefined;
        const verdict = classifyCoinGeckoResponse(raw.status, body, { isProbe });
        io.log({ upstream: UPSTREAM_NAME, event: 'attempt', status: raw.status, attempt });
        if (verdict.kind === 'failure') {
          const wait = verdict.code === 'rate_limited' ? retryAfterMs(raw.headers, io.clock.now()) : undefined;
          throw new UpstreamError(UPSTREAM_NAME, verdict.code, { status: raw.status, counted: verdict.counted, ...(wait === undefined ? {} : { retryAfterMs: wait }) });
        }
        if (body === undefined) throw new UpstreamError(UPSTREAM_NAME, 'malformed_response', { status: raw.status });
        const parsed = schema.safeParse(body);
        if (!parsed.success) throw new UpstreamError(UPSTREAM_NAME, 'malformed_response', { status: raw.status });
        return parsed.data;
      },
    });
  }

  function parseOptionalJson(text: string): unknown {
    try {
      return parseJson(UPSTREAM_NAME, text, 0);
    } catch {
      return undefined;
    }
  }

  /** How the probe that opened the breaker failed: an authentication failure after the key's end is the key's end. */
  let openedBy: UpstreamErrorCode | null = null;
  const forced = options.forceUnavailable === true;
  if (forced) io.log({ upstream: UPSTREAM_NAME, event: 'breaker_open', code: 'override' });

  const paused = (): UpstreamError =>
    new UpstreamError(UPSTREAM_NAME, 'breaker_open', { keyEnded: (forced || openedBy === 'unauthorized') && io.clock.now() > HACKATHON_KEY_ENDS_AT_MS });

  /**
   * The breaker's own fixed request: wrapped SOL on the onchain endpoint that prices every wallet (no user input in it). It opens
   * on a counted failure only; once open, only an answer closes it (a 429 says nothing).
   */
  async function runProbe(): Promise<void> {
    await singleFlight('probe', async () => {
      let outcome: 'answered' | 'counted' | 'other' = 'answered';
      try {
        await fetchJson(`/onchain/networks/solana/tokens/multi/${SOL_MINT}`, {}, tokensMultiSchemaFor([SOL_MINT]), true);
      } catch (error) {
        if (!(error instanceof UpstreamError)) throw error;
        outcome = error.counted ? 'counted' : 'other';
        if (error.counted) openedBy = error.code;
      }
      const wasOpen = breaker.isOpen();
      const open = outcome === 'counted' || (wasOpen && outcome !== 'answered');
      breaker.recordProbe(!open);
      io.log({ upstream: UPSTREAM_NAME, event: 'probe', code: outcome });
      if (open && !wasOpen) io.log({ upstream: UPSTREAM_NAME, event: 'breaker_open' });
      if (!open && wasOpen) io.log({ upstream: UPSTREAM_NAME, event: 'breaker_closed' });
    });
  }

  /** A call as the app makes it: override and breaker first, then the request, then the breaker's bookkeeping. */
  async function call<T>(path: string, query: Record<string, string>, schema: Schema<T>, maxBytes?: number): Promise<T> {
    if (forced) throw paused();
    if (breaker.isOpen()) {
      if (breaker.probeDue()) await runProbe();
      if (breaker.isOpen()) throw paused();
    }
    // The bookkeeping is the shared request's, not each caller's: one failure upstream counts once.
    return singleFlight(`${path}?${new URLSearchParams(query)}`, async () => {
      try {
        const value = await fetchJson(path, query, schema, false, maxBytes);
        breaker.recordSuccess();
        return value;
      } catch (error) {
        if (error instanceof UpstreamError && error.counted && breaker.recordCountedFailure()) {
          await runProbe();
          if (breaker.isOpen()) throw paused();
        }
        throw error;
      }
    });
  }

  const needMints = (mints: readonly string[], max: number): string => {
    if (mints.length === 0 || mints.length > max || new Set(mints).size !== mints.length || !mints.every((m) => isMint(m))) throw new UpstreamError(UPSTREAM_NAME, 'validation');
    return mints.join(',');
  };
  const needMint = (mint: string): string => needMints([mint], 1);

  const poolOhlcvPage = async (pool: string, mint: string, beforeTimestamp?: number) => {
    if (!isMint(pool)) throw new UpstreamError(UPSTREAM_NAME, 'validation');
    const query: Record<string, string> = { aggregate: '1', limit: '1000', currency: 'usd', token: needMint(mint) };
    if (beforeTimestamp !== undefined) {
      if (!Number.isInteger(beforeTimestamp) || beforeTimestamp < 0) throw new UpstreamError(UPSTREAM_NAME, 'validation');
      query['before_timestamp'] = String(beforeTimestamp);
    }
    return call(`/onchain/networks/solana/pools/${pool}/ohlcv/day`, query, ohlcvSchema);
  };

  return {
    /**
     * Name, logo, price, reserve and the top pools of up to 50 mints. Every requested mint comes back as `read`, `unreadable`
     * (its row was malformed: never priced, never "unlisted", never "no market") or `unlisted` (the answer has no row for it).
     * With `inactiveSource`, a token without an active pool is priced from its last trade, and every row says when that was.
     */
    tokensMulti: async (mints: readonly string[], options: { readonly inactiveSource?: boolean } = {}) =>
      call(`/onchain/networks/solana/tokens/multi/${needMints(mints, MULTI_MAX)}`, { include: 'top_pools', include_composition: 'true', ...(options.inactiveSource ? { include_inactive_source: 'true' } : {}) }, tokensMultiSchemaFor(mints)),
    tokenInfo: async (mint: string) => call(`/onchain/networks/solana/tokens/${needMint(mint)}/info`, {}, tokenInfoSchema),
    /** One page of pools, busiest first. HTTP 404 (`not_found`) means CoinGecko does not know the token. */
    tokenPools: async (mint: string, page = 1) => {
      if (!Number.isInteger(page) || page < 1 || page > 10) throw new UpstreamError(UPSTREAM_NAME, 'validation');
      return call(`/onchain/networks/solana/tokens/${needMint(mint)}/pools`, { page: String(page), sort: POOL_SORT }, tokenPoolsSchema);
    },
    /** One page of day candles (newest first, about six months). `beforeTimestamp` is inclusive. */
    poolOhlcvPage,
    /** Every coin CoinGecko lists with a Solana address (R-N2): one large answer, so its own size cap; it counts toward the breaker like any call. */
    solanaCoins: async () => call('/coins/list', { include_platform: 'true' }, coinListSchema, COIN_INDEX.maxBytes),
    /** SOL in USD (a JSON double, flagged), with CoinGecko's reference prices of USDC and USDT in the same request. */
    solPrice: async () => call('/simple/price', { ids: Object.values(REFERENCE_PRICE_IDS).join(','), vs_currencies: 'usd' }, solPriceSchema),
    /** What the circuit breaker currently says (for the degraded-mode banner, R5.3). */
    unavailable: () => options.forceUnavailable === true || breaker.isOpen(),
    attempts: () => state.attempts,
  };
}

export type CoinGeckoClient = ReturnType<typeof createCoinGeckoClient>;
