// R3.2: what a market record amounts to (SPEC 4.3, 8.3; planning/R32_DESIGN.md). Pure, over R3.1's facts: a class, which pools it
// speaks for, whether CoinGecko's own stamp contradicts the candles, the order the facts are told in, and what the holding would
// have been at the peak. It says what was measured, never why.
import { THRESHOLDS } from './constants';
import type { MarketFacts } from './market-record';
import { mul, type Decimal } from './money';

const DAY_SECONDS = 86_400;

/** The part of a market record the analysis reads (`MarketRecord` of the browser client fits it). */
export type RecordReading =
  | { readonly state: 'read'; readonly facts: MarketFacts; readonly pools: { readonly listed: number; readonly more: boolean; readonly checked: number } }
  | { readonly state: 'no-pool' | 'unreadable' | 'too-many-pools' | 'unavailable' | 'limit' };

export type MarketClass =
  /** CoinGecko tracks no pool. */
  | 'no-pool'
  /** A $10 day in the last 30 days. */
  | 'trading'
  /** The last $10 day was 31 to 90 days ago. */
  | 'fading'
  /** Longer ago than that, or never. */
  | 'dormant'
  /** CoinGecko saw a trade later than any in the pools read, and not every pool was read. */
  | 'elsewhere'
  /** Not read, or a recent page is missing and nothing recent was seen. */
  | 'unknown';

/** The facts there are to tell, named; R3.3 words them. */
export type RecordFact = 'no-pool' | 'incomplete' | 'elsewhere' | 'quiet-since' | 'still-trading' | 'last-meaningful' | 'peak' | 'since-peak' | 'first-trade' | 'coverage';

export interface Coverage {
  readonly checked: number;
  readonly listed: number;
  /** The list was full: there may be more. */
  readonly more: boolean;
  readonly complete: boolean;
}

export interface MarketAnalysis {
  readonly class: MarketClass;
  readonly coverage: Coverage | null;
  /** CoinGecko's last-trade stamp is at least two days after the newest trade in the pools read. */
  readonly stampConflict: boolean;
  /** The last day traded, when there was none in the last 30 days and nothing says otherwise. It is told first. */
  readonly quietSince: number | null;
  /** What the balance would have been at the peak, and whether that is more than traded in the whole week of the peak. */
  readonly atPeak: { readonly usd: Decimal; readonly weekVolumeUsd: Decimal; readonly exceedsVolume: boolean } | null;
  /** The facts in the order they are told. */
  readonly order: readonly RecordFact[];
}

export interface AnalysisInput {
  /** CoinGecko's last-trade time for the token's price source (epoch seconds), from pricing; null when it gave none. */
  readonly stamp: number | null;
  /** The holding, in whole tokens; null when unknown. */
  readonly balance: Decimal | null;
  readonly nowMs: number;
}

const nothingRead = (cls: 'no-pool' | 'unknown'): MarketAnalysis => ({ class: cls, coverage: null, stampConflict: false, quietSince: null, atPeak: null, order: [cls === 'no-pool' ? 'no-pool' : 'incomplete'] });

export function analyseRecord(record: RecordReading, input: AnalysisInput): MarketAnalysis {
  if (record.state === 'no-pool') return nothingRead('no-pool');
  if (record.state !== 'read') return nothingRead('unknown');
  const { facts, pools } = record;
  const coverage: Coverage = { ...pools, complete: !pools.more && pools.checked >= pools.listed };
  const today = Math.floor(input.nowMs / 1000 / DAY_SECONDS) * DAY_SECONDS;
  const since = (days: number) => today - (days - 1) * DAY_SECONDS;

  // Two days, so that a trade not yet in today's candle is no contradiction.
  const stampConflict = input.stamp !== null && facts.lastTrade !== null && Math.floor(input.stamp / DAY_SECONDS) * DAY_SECONDS >= facts.lastTrade + 2 * DAY_SECONDS;
  const last = facts.lastMeaningfulDay;
  const cls: MarketClass =
    stampConflict && !coverage.complete
      ? 'elsewhere'
      : // Something seen stays seen; that nothing happened needs every recent page.
        last !== null && last >= since(THRESHOLDS.windowDays)
        ? 'trading'
        : facts.partial
          ? 'unknown'
          : last !== null && last >= since(THRESHOLDS.dormantAfterDays)
            ? 'fading'
            : 'dormant';
  const quietSince = !facts.partial && !stampConflict && facts.lastTrade !== null && facts.lastTrade < since(THRESHOLDS.windowDays) ? facts.lastTrade : null;

  const atPeakUsd = facts.peak && input.balance ? mul(input.balance, facts.peak.closeUsd) : null;
  const atPeak = facts.peak && atPeakUsd ? { usd: atPeakUsd, weekVolumeUsd: facts.peak.volumeUsd, exceedsVolume: facts.peak.volumeUsd.lt(atPeakUsd) } : null;

  const lead: RecordFact = cls === 'elsewhere' ? 'elsewhere' : cls === 'unknown' ? 'incomplete' : quietSince !== null ? 'quiet-since' : cls === 'trading' ? 'still-trading' : 'last-meaningful';
  const there: Partial<Record<RecordFact, boolean>> = {
    'last-meaningful': last !== null && cls !== 'trading' && cls !== 'unknown',
    peak: facts.peak !== null,
    // "Since the peak" speaks of now, which a missing page cannot.
    'since-peak': facts.sincePeak !== null && !facts.partial,
    'first-trade': facts.firstTrade !== null,
    coverage: true,
  };
  const rest = (['last-meaningful', 'peak', 'since-peak', 'first-trade', 'coverage'] as const).filter((fact) => there[fact] && fact !== lead);
  return { class: cls, coverage, stampConflict, quietSince, atPeak, order: [lead, ...rest] };
}
