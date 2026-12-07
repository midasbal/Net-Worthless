// R3.1: what a token's pools and daily candles say (SPEC 4.3; planning/R31_DESIGN.md). Pure: which pools are read, whether an older
// page is asked for, and the facts. All of it is CoinGecko's data, and nothing here says why anything happened.
import { MARKET_RECORD, THRESHOLDS } from './constants';
import { div, fromInteger, isZero, lt, mul, parseDecimal, sub, sum, type Decimal } from './money';

const DAY_SECONDS = 86_400;
/** CoinGecko's onchain candles start in September 2021: a pool older than that has days it cannot show. */
export const HISTORY_FLOOR = Date.UTC(2021, 8, 1) / 1000;

/** `full`: a record the user reads, the busiest pools paged to their start. `recent`: the burn gate, page 0 of every pool. */
export type RecordMode = 'full' | 'recent';

export interface PoolRef {
  readonly address: string;
  /** Epoch seconds; null when CoinGecko does not say. */
  readonly createdAt: number | null;
}

export interface DayCandle {
  /** Epoch seconds of the start of the UTC day. */
  readonly timestamp: number;
  readonly close: Decimal;
  readonly volumeUsd: Decimal;
}

export interface PoolListing {
  readonly pools: readonly PoolRef[];
  /** The first page was full: there may be more pools than it holds. */
  readonly more: boolean;
}

/** The pools to read, in the list's order (busiest first); null when the gate may not judge so many. */
export function poolsToCheck(listing: PoolListing, mode: RecordMode): readonly PoolRef[] | null {
  if (mode === 'full') return listing.pools.slice(0, MARKET_RECORD.displayModePools);
  return listing.more || listing.pools.length > MARKET_RECORD.maxPoolsForGate ? null : listing.pools;
}

export type PagingStep = { readonly done: true; readonly startReached: boolean } | { readonly done: false; readonly before: number };

/**
 * After a page: whether to ask for an older one. `before` is what this page was asked with (inclusive, so it repeats that candle).
 * The start is reached at the pool's creation day plus one, or when CoinGecko has nothing older, unless the pool is older than
 * CoinGecko's history, which then ends where the history does, not where the pool began.
 */
export function pagingStep(page: readonly DayCandle[], before: number | undefined, createdAt: number | null): PagingStep {
  const oldest = page.reduce((least, c) => Math.min(least, c.timestamp), before ?? Number.POSITIVE_INFINITY);
  if (createdAt !== null && oldest <= createdAt + DAY_SECONDS) return { done: true, startReached: true };
  const nothingOlder = page.length === 0 || (before !== undefined && oldest >= before);
  if (!nothingOlder) return { done: false, before: oldest };
  const cutByHistory = (createdAt !== null && createdAt < HISTORY_FLOOR) || oldest <= HISTORY_FLOOR + 7 * DAY_SECONDS;
  return { done: true, startReached: !cutByHistory };
}

export interface PoolHistory {
  readonly pool: PoolRef;
  /** By day; the repeated candle of each page boundary is one entry. */
  readonly candles: ReadonlyMap<number, DayCandle>;
  /** Page 0 was read: what is recent in this pool is known. */
  readonly recentRead: boolean;
  /** Nothing of this pool's history is missing before its oldest candle. */
  readonly startReached: boolean;
}

export interface MarketFacts {
  /** Over the pools read; "or earlier" whenever an earlier day could exist. */
  readonly firstTrade: { readonly day: number; readonly orEarlier: boolean } | null;
  readonly lastTrade: number | null;
  /** The last day on which one pool traded at least $10. */
  readonly lastMeaningfulDay: number | null;
  readonly tradingDays: number;
  /** The last 30 days, today included. */
  readonly recent: { readonly volumeUsd: Decimal; readonly days: number };
  /** The highest close of a day with at least $10 in that pool. */
  readonly peak: { readonly closeUsd: Decimal; readonly day: number } | null;
  /** The close of the newest such day, and how far under the peak it is, in percent. */
  readonly sincePeak: { readonly closeUsd: Decimal; readonly day: number; readonly belowPercent: Decimal } | null;
  /** A pool's recent page is missing: no absence may be concluded from these facts. */
  readonly partial: boolean;
}

const MEANINGFUL = parseDecimal(THRESHOLDS.meaningfulDayUsd);

export function marketFacts(histories: readonly PoolHistory[], listing: PoolListing, nowMs: number): MarketFacts {
  // A candle with nothing traded is no trade day.
  const trades = histories.flatMap((h) => [...h.candles.values()]).filter((c) => !isZero(c.volumeUsd));
  const days = (list: readonly DayCandle[]) => new Set(list.map((c) => c.timestamp)).size;
  const first = trades.length > 0 ? trades.reduce((least, c) => Math.min(least, c.timestamp), Number.POSITIVE_INFINITY) : null;
  const last = trades.length > 0 ? trades.reduce((most, c) => Math.max(most, c.timestamp), 0) : null;
  const from = Math.floor(nowMs / 1000 / DAY_SECONDS) * DAY_SECONDS - (THRESHOLDS.windowDays - 1) * DAY_SECONDS;
  const recent = trades.filter((c) => c.timestamp >= from);

  const meaningful = trades.filter((c) => !lt(c.volumeUsd, MEANINGFUL));
  const peak = meaningful.reduce<DayCandle | null>((best, c) => (best === null || best.close.lt(c.close) ? c : best), null);
  // Newest; of two pools on the same day, the one that traded more.
  const latest = meaningful.reduce<DayCandle | null>((best, c) => (best === null || c.timestamp > best.timestamp || (c.timestamp === best.timestamp && best.volumeUsd.lt(c.volumeUsd)) ? c : best), null);

  // A pool not read, and older than the first day found (or of unknown age), may have traded earlier.
  const read = new Set(histories.map((h) => h.pool.address));
  const olderUnread = first !== null && listing.pools.some((p) => !read.has(p.address) && (p.createdAt === null || p.createdAt < first));
  return {
    firstTrade: first === null ? null : { day: first, orEarlier: listing.more || olderUnread || histories.some((h) => !h.startReached) },
    lastTrade: last,
    lastMeaningfulDay: latest?.timestamp ?? null,
    tradingDays: days(trades),
    recent: { volumeUsd: sum(recent.map((c) => c.volumeUsd)), days: days(recent) },
    peak: peak ? { closeUsd: peak.close, day: peak.timestamp } : null,
    sincePeak: peak && latest && !isZero(peak.close) ? { closeUsd: latest.close, day: latest.timestamp, belowPercent: mul(div(sub(peak.close, latest.close), peak.close), fromInteger(100n)) } : null,
    partial: histories.some((h) => !h.recentRead),
  };
}
