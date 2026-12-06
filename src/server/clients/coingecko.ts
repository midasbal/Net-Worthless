// The CoinGecko client (roadmap R0.7), server only: Pro base URL and key header, the endpoints of SPEC 5 and nothing else,
// zod schemas from the recorded fixtures, timeouts, bounded retries, a per-instance limiter, single-flight, the circuit
// breaker of SPEC 11 and the manual override. See planning/R07_DESIGN.md for the policy.
import 'server-only';

import { isMint } from '@core/address';
import { classifyCoinGeckoResponse, createBreaker, type Breaker } from '@core/breaker';
import { MARKET_RECORD, MINT_LIST_MAX, UPSTREAM } from '@core/constants';
import { backoffMs, createSingleFlight, createTokenBucket, withRetry } from '@core/flow';
import type { UpstreamIo } from '@core/io';
import { UpstreamError } from '@core/upstream-error';

import { ohlcvSchema, solPriceSchema, tokenInfoSchema, tokenPoolsSchema, tokenPriceSchemaFor, tokensMultiSchemaFor, type Candle } from './coingecko-schemas';
import { parseJson, retryAfterMs, sendOnce } from '@core/http';

const UPSTREAM_NAME = 'coingecko';
const MAX_BYTES = 6_000_000;
const MULTI_MAX = MINT_LIST_MAX.tokensMulti;
const PRICE_MAX = MINT_LIST_MAX.tokenPrice;
const DAY_SECONDS = 86_400;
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

export interface OhlcvHistory {
  /** Newest first, one candle per timestamp (the boundary duplicate of each page is removed). */
  readonly candles: readonly Candle[];
  readonly pages: number;
  /** True when the page cap was hit before the pool's first day: the first day is "or earlier". */
  readonly truncated: boolean;
}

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
  async function fetchJson<T>(path: string, query: Record<string, string>, schema: Schema<T>, isProbe: boolean): Promise<T> {
    const url = `${UPSTREAM.coingecko.origin}${UPSTREAM.coingecko.basePath}${path}${Object.keys(query).length > 0 ? `?${new URLSearchParams(query)}` : ''}`;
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
        const raw = await sendOnce(io, UPSTREAM_NAME, url, { method: 'GET', headers: { 'x-cg-pro-api-key': apiKey, accept: 'application/json' } }, { timeoutMs: UPSTREAM.coingecko.timeoutMs, maxBytes: MAX_BYTES });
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

  /** The breaker's own fixed request: the SOL price (no user input in it). Any answer that is not a counted failure means "reachable". */
  async function runProbe(): Promise<void> {
    await singleFlight('probe', async () => {
      let healthy = true;
      try {
        await fetchJson('/simple/price', { ids: 'solana', vs_currencies: 'usd' }, solPriceSchema, true);
      } catch (error) {
        healthy = !(error instanceof UpstreamError && error.counted);
      }
      const wasOpen = breaker.isOpen();
      breaker.recordProbe(healthy);
      io.log({ upstream: UPSTREAM_NAME, event: 'probe', code: healthy ? 'healthy' : 'failed' });
      if (!healthy && !wasOpen) io.log({ upstream: UPSTREAM_NAME, event: 'breaker_open' });
      if (healthy && wasOpen) io.log({ upstream: UPSTREAM_NAME, event: 'breaker_closed' });
    });
  }

  /** A call as the app makes it: override and breaker first, then the request, then the breaker's bookkeeping. */
  async function call<T>(path: string, query: Record<string, string>, schema: Schema<T>): Promise<T> {
    if (options.forceUnavailable === true) throw new UpstreamError(UPSTREAM_NAME, 'breaker_open');
    if (breaker.isOpen()) {
      if (breaker.probeDue()) await runProbe();
      if (breaker.isOpen()) throw new UpstreamError(UPSTREAM_NAME, 'breaker_open');
    }
    const key = `${path}?${new URLSearchParams(query)}`;
    try {
      const value = await singleFlight(key, () => fetchJson(path, query, schema, false));
      breaker.recordSuccess();
      return value;
    } catch (error) {
      if (error instanceof UpstreamError && error.counted && breaker.recordCountedFailure()) await runProbe();
      throw error;
    }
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
     * Name, logo, price, reserve and the top pools of up to 30 mints. Every requested mint comes back as `read`, `unreadable`
     * (its row was malformed: never priced, never "unlisted", never "no market") or `unlisted` (the answer has no row for it).
     */
    tokensMulti: async (mints: readonly string[]) => call(`/onchain/networks/solana/tokens/multi/${needMints(mints, MULTI_MAX)}`, { include: 'top_pools' }, tokensMultiSchemaFor(mints)),
    /** Price, reserve and the last-trade stamp of the price-source pool, for up to 100 mints. */
    tokenPrices: async (mints: readonly string[]) =>
      call(`/onchain/simple/networks/solana/token_price/${needMints(mints, PRICE_MAX)}`, { include_inactive_source: 'true', include_total_reserve_in_usd: 'true' }, tokenPriceSchemaFor(mints)),
    tokenInfo: async (mint: string) => call(`/onchain/networks/solana/tokens/${needMint(mint)}/info`, {}, tokenInfoSchema),
    /** One page of pools, busiest first. HTTP 404 (`not_found`) means CoinGecko does not know the token. */
    tokenPools: async (mint: string, page = 1) => {
      if (!Number.isInteger(page) || page < 1 || page > 10) throw new UpstreamError(UPSTREAM_NAME, 'validation');
      return call(`/onchain/networks/solana/tokens/${needMint(mint)}/pools`, { page: String(page), sort: POOL_SORT }, tokenPoolsSchema);
    },
    /** One page of day candles (newest first, about six months). `beforeTimestamp` is inclusive. */
    poolOhlcvPage,
    /**
     * The paging algorithm of SPEC 4.3: page 0, then `before_timestamp` = the oldest candle (inclusive, so each page repeats
     * one candle, removed here), stopping at the pool's creation day plus one day, at an empty page, or at `maxPages`.
     */
    async poolOhlcvHistory(pool: string, mint: string, createdAtSeconds: number | null, maxPages: number = MARKET_RECORD.maxPagesPerPool): Promise<OhlcvHistory> {
      const byTimestamp = new Map<number, Candle>();
      let before: number | undefined;
      let pages = 0;
      let truncated = false;
      while (pages < maxPages) {
        const page = await poolOhlcvPage(pool, mint, before);
        pages += 1;
        for (const candle of page) if (!byTimestamp.has(candle.timestamp)) byTimestamp.set(candle.timestamp, candle);
        if (page.length === 0) break;
        const oldest = Math.min(...page.map((c) => c.timestamp));
        if (createdAtSeconds !== null && oldest <= createdAtSeconds + DAY_SECONDS) break;
        if (oldest === before) break; // the page added nothing: a safeguard against looping
        before = oldest;
        if (pages === maxPages) truncated = true;
      }
      return { candles: [...byTimestamp.values()].sort((a, b) => b.timestamp - a.timestamp), pages, truncated };
    },
    /** SOL in USD (a JSON double, flagged). Also the breaker's probe. */
    solPrice: async () => call('/simple/price', { ids: 'solana', vs_currencies: 'usd' }, solPriceSchema),
    /** What the circuit breaker currently says (for the degraded-mode banner, R5.3). */
    unavailable: () => options.forceUnavailable === true || breaker.isOpen(),
    attempts: () => state.attempts,
  };
}

export type CoinGeckoClient = ReturnType<typeof createCoinGeckoClient>;
