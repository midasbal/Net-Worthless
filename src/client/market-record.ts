// R3.1, browser side: a token's market record through our own routes (planning/R31_DESIGN.md), so CoinGecko's key, breaker, limits
// and schemas stay on the server. Page 0 of every chosen pool comes first, then older pages in turn, within the caps. Older candles
// never change: they are kept for the session, and only page 0 is asked for again after a few minutes.
import * as z from 'zod/mini';

import type { CoinGeckoStatus } from '@core/fallback';
import { isMint } from '@core/address';
import { API, MARKET_RECORD, THRESHOLDS } from '@core/constants';
import type { Clock, Fetch, Random, Sleep } from '@core/io';
import { marketFacts, pagingStep, poolsToCheck, type DayCandle, type MarketFacts, type PoolHistory, type PoolListing, type PoolRef, type RecordMode } from '@core/market-record';
import { sum, tryParseDecimal, type Decimal } from '@core/money';

import { createLookup, ReadError, type RpcCall } from './account-reader';
import { withRetries } from './simulation-gate';

/** CoinGecko returns twenty pools a page: a full page means there may be more. */
const POOL_PAGE = 20;

const listAnswer = z.object({ state: z.enum(['ok', 'unreadable']), pools: z.array(z.object({ address: z.string(), createdAt: z.nullable(z.string()) })) });
const candlesAnswer = z.array(z.object({ timestamp: z.number(), close: z.string(), volumeUsd: z.string() }));

export type MarketRecord = { readonly mint: string; readonly mode: RecordMode; /** CoinGecko requests this record cost. */ readonly calls: number } & (
  | {
      readonly state: 'read';
      readonly facts: MarketFacts;
      readonly pools: { readonly listed: number; readonly more: boolean; readonly checked: number };
      /** Pages read of each pool checked, in the list's order. */
      readonly pages: readonly number[];
      /** The session's budget ran out while it was being read. */
      readonly limitReached: boolean;
    }
  /** CoinGecko tracks no pool for the token. */
  | { readonly state: 'no-pool' }
  /** The list of pools could not be read whole: nothing may be concluded from it. */
  | { readonly state: 'unreadable' }
  /** Gate mode only: more pools than it may judge. */
  | { readonly state: 'too-many-pools'; readonly listed: number }
  | { readonly state: 'unavailable' }
  /** The session's budget for records is spent. */
  | { readonly state: 'limit' }
);

interface Kept {
  readonly candles: Map<number, DayCandle>;
  /** When page 0 was last read; 0 before that. */
  recentAt: number;
  /** What to ask next for older days; null when there is nothing to ask. Undefined before page 0. */
  before: number | null | undefined;
  startReached: boolean;
  pages: number;
}

export interface MarketRecordDeps {
  readonly fetch: Fetch;
  readonly origin?: string;
  readonly clock: Clock;
  readonly sleep: Sleep;
  readonly random: Random;
  /** Requests allowed for full records this session; SPEC's 40 unless told otherwise. */
  readonly sessionBudget?: number;
  /** `enrichment.status`: an unavailable answer here counts too. */
  readonly status?: CoinGeckoStatus;
}

export function createMarketRecords(deps: MarketRecordDeps) {
  const origin = deps.origin === undefined ? {} : { origin: deps.origin };
  const listCall: RpcCall = withRetries(createLookup({ fetch: deps.fetch, ...origin, path: '/api/cg/token-pools' }), deps);
  const pageCall: RpcCall = withRetries(createLookup({ fetch: deps.fetch, ...origin, path: '/api/cg/pool-ohlcv' }), deps);
  const lists = new Map<string, { listing: PoolListing | 'none'; at: number }>();
  const histories = new Map<string, Kept>();
  const flying = new Map<string, Promise<MarketRecord>>();
  /** Requests made for `full` records this session (SPEC A5). The gate's budget per run is R3.4's. */
  let spent = 0;

  const fresh = (at: number, seconds: number) => deps.clock.now() - at < seconds * 1000;

  async function listing(mint: string, take: () => boolean): Promise<PoolListing | 'none' | 'unreadable' | 'unavailable' | 'limit'> {
    const known = lists.get(mint);
    if (known && fresh(known.at, API.cacheSeconds.tokenPools)) return known.listing;
    if (!take()) return 'limit';
    try {
      const parsed = z.safeParse(listAnswer, await listCall({ mint }));
      if (!parsed.success) return 'unavailable';
      if (parsed.data.state === 'unreadable' || parsed.data.pools.some((p) => !isMint(p.address))) return 'unreadable';
      const pools: PoolRef[] = parsed.data.pools.map((p) => {
        const created = p.createdAt === null ? Number.NaN : Date.parse(p.createdAt);
        return { address: p.address, createdAt: Number.isNaN(created) ? null : Math.floor(created / 1000) };
      });
      const result: PoolListing | 'none' = pools.length === 0 ? 'none' : { pools, more: pools.length >= POOL_PAGE };
      lists.set(mint, { listing: result, at: deps.clock.now() });
      return result;
    } catch (error) {
      if (!(error instanceof ReadError)) throw error;
      deps.status?.failed(error.apiCode, error.reason);
      if (error.apiCode !== 'not_found') return 'unavailable';
      lists.set(mint, { listing: 'none', at: deps.clock.now() });
      return 'none';
    }
  }

  /** One page of one pool; null when it could not be had. */
  async function page(pool: string, mint: string, before: number | undefined): Promise<DayCandle[] | null> {
    try {
      const parsed = z.safeParse(candlesAnswer, await pageCall({ pool, mint, ...(before === undefined ? {} : { before: String(before) }) }));
      if (!parsed.success) return null;
      const candles: DayCandle[] = [];
      for (const row of parsed.data) {
        const [close, volumeUsd] = [tryParseDecimal(row.close), tryParseDecimal(row.volumeUsd)];
        if (!Number.isSafeInteger(row.timestamp) || row.timestamp < 0 || !close || !volumeUsd) return null;
        candles.push({ timestamp: row.timestamp, close, volumeUsd });
      }
      return candles;
    } catch (error) {
      if (!(error instanceof ReadError)) throw error;
      deps.status?.failed(error.apiCode, error.reason);
      return null;
    }
  }

  async function build(mint: string, mode: RecordMode, shownUsd: Decimal | null): Promise<MarketRecord> {
    let calls = 0;
    let limitReached = false;
    const take = () => {
      if (mode === 'full') {
        if (spent >= (deps.sessionBudget ?? MARKET_RECORD.maxDisplayCallsPerSession)) {
          limitReached = true;
          return false;
        }
        spent += 1;
      }
      calls += 1;
      return true;
    };
    const list = await listing(mint, take);
    if (list === 'none') return { mint, mode, calls, state: 'no-pool' };
    if (list === 'unreadable' || list === 'unavailable' || list === 'limit') return { mint, mode, calls, state: list };
    const chosen = poolsToCheck(list, mode);
    if (chosen === null) return { mint, mode, calls, state: 'too-many-pools', listed: list.pools.length };

    const open = (pool: PoolRef) => {
      const key = `${pool.address}:${mint}`;
      const known = histories.get(key) ?? { candles: new Map<number, DayCandle>(), recentAt: 0, before: undefined, startReached: false, pages: 0 };
      histories.set(key, known);
      return { pool, history: known };
    };
    const kept = chosen.map(open);

    let pages = 0;
    const failed = new Set<string>();
    const read = async (pool: PoolRef, history: Kept, before: number | undefined): Promise<boolean> => {
      if (pages >= MARKET_RECORD.maxPagingCallsPerToken || !take()) return false;
      pages += 1;
      const candles = await page(pool.address, mint, before);
      if (candles === null) {
        failed.add(pool.address);
        return false;
      }
      history.pages += 1;
      // A newer reading of a day replaces the older one (today's candle grows).
      for (const candle of candles) history.candles.set(candle.timestamp, candle);
      const step = pagingStep(candles, before, pool.createdAt);
      // A refreshed page 0 does not undo how far back the older pages already reached.
      if (before !== undefined || history.before === undefined) {
        history.before = step.done ? null : step.before;
        history.startReached = step.done && step.startReached;
      }
      return true;
    };

    const readThrough = async (pools: typeof kept) => {
      // Page 0 of every pool first: a record that is cut short still knows each pool's recent days.
      for (const { pool, history } of pools) {
        if (history.recentAt !== 0 && fresh(history.recentAt, API.cacheSeconds.poolOhlcv)) continue;
        history.recentAt = (await read(pool, history, undefined)) ? deps.clock.now() : 0;
      }
      // Then older pages, one pool after the other in turn.
      for (let more = mode === 'full'; more; ) {
        more = false;
        for (const { pool, history } of pools) {
          if (typeof history.before !== 'number' || history.pages >= MARKET_RECORD.maxPagesPerPool || failed.has(pool.address)) continue;
          if (await read(pool, history, history.before)) more = true;
        }
      }
    };
    await readThrough(kept);

    // The other pools, only when they can decide something (R3.4): the value on the row is still more than everything traded in
    // the two busiest, so "more than ever traded" may be true, and it needs every pool. Only with six pools or fewer, and only
    // if the caps leave a page for each: otherwise the line could not be said and the calls would buy nothing.
    const others = mode === 'full' && !list.more && list.pools.length <= MARKET_RECORD.maxPoolsForGate ? list.pools.slice(kept.length) : [];
    const traded = () => sum(kept.flatMap((k) => [...k.history.candles.values()].map((c) => c.volumeUsd)));
    const room = Math.min(MARKET_RECORD.maxPagingCallsPerToken - pages, (deps.sessionBudget ?? MARKET_RECORD.maxDisplayCallsPerSession) - spent);
    if (shownUsd && others.length > 0 && others.length <= room && traded().lt(shownUsd)) {
      const more = others.map(open);
      kept.push(...more);
      await readThrough(more);
    }

    const found: PoolHistory[] = kept.map(({ pool, history }) => ({ pool, candles: history.candles, recentRead: history.recentAt !== 0, startReached: history.startReached }));
    return {
      mint,
      mode,
      calls,
      state: 'read',
      facts: marketFacts(found, list, deps.clock.now()),
      pools: { listed: list.pools.length, more: list.more, checked: kept.length },
      pages: kept.map((k) => k.history.pages),
      limitReached,
    };
  }

  /**
   * One record at a time for a token and mode: a second request while it is being read shares it. `shownUsd`: the value on the
   * row, which decides whether a full record reads beyond the two busiest pools.
   */
  function record(mint: string, mode: RecordMode, options: { readonly shownUsd?: Decimal | null } = {}): Promise<MarketRecord> {
    // In fallback a record kept from before is not shown either (SPEC 11).
    if (deps.status?.state().unavailable) return Promise.resolve({ mint, mode, calls: 0, state: 'unavailable' });
    const shownUsd = options.shownUsd ?? null;
    const key = `${mode}:${mint}:${shownUsd?.toString() ?? ''}`;
    let running = flying.get(key);
    if (!running) {
      running = build(mint, mode, shownUsd).finally(() => flying.delete(key));
      flying.set(key, running);
    }
    return running;
  }

  /**
   * The days a record's chart draws, from what was already read (it asks for nothing): for each day, the close in the pool that
   * traded most that day, over days with a meaningful trade. In fallback nothing is handed out.
   */
  function series(mint: string): readonly DayCandle[] {
    if (deps.status?.state().unavailable) return [];
    const days = new Map<number, DayCandle>();
    for (const [key, history] of histories) {
      if (!key.endsWith(`:${mint}`)) continue;
      for (const candle of history.candles.values()) {
        if (candle.volumeUsd.lt(THRESHOLDS.meaningfulDayUsd)) continue;
        const known = days.get(candle.timestamp);
        if (!known || candle.volumeUsd.gt(known.volumeUsd)) days.set(candle.timestamp, candle);
      }
    }
    return [...days.values()].sort((a, b) => a.timestamp - b.timestamp);
  }

  return { record, series, spent: () => spent };
}
