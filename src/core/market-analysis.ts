// R3.2: what a market record amounts to (SPEC 4.3, 8.3; planning/R32_DESIGN.md). Pure, over R3.1's facts: a class, which pools it
// speaks for, whether CoinGecko's own stamp contradicts the candles, the order the facts are told in, and what the holding would
// have been at the peak. It says what was measured, never why.
import { THRESHOLDS } from './constants';
import type { MarketFacts } from './market-record';
import { lt, mul, parseDecimal, sub, ZERO, type Decimal } from './money';

const DAY_SECONDS = 86_400;
const NEAR = parseDecimal(THRESHOLDS.peakNearPercent);
const abs = (value: Decimal): Decimal => (lt(value, ZERO) ? sub(ZERO, value) : value);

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
export type RecordFact = 'no-pool' | 'incomplete' | 'elsewhere' | 'quiet-since' | 'still-trading' | 'more-than-traded' | 'jupiter' | 'last-meaningful' | 'peak' | 'since-peak' | 'first-trade' | 'coverage';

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
  /** Why a record was not read; null when it was, or when there is no pool. */
  readonly unread: 'unreadable' | 'too-many-pools' | 'unavailable' | 'limit' | null;
  /**
   * The value on the row against everything ever traded in the token's pools: only when the value is more, every listed pool was
   * read with no recent page missing, and nothing points to trading elsewhere. `since` is set when earlier days are missing.
   */
  readonly overTraded: { readonly shownUsd: Decimal; readonly basis: 'current' | 'old'; readonly tradedUsd: Decimal; readonly since: number | null } | null;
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
  /** The value the row shows: at the current price, or at an old one; null when it shows none. */
  readonly shown: { readonly usd: Decimal; readonly basis: 'current' | 'old' } | null;
  /** Jupiter refused the holding; said in the record only then. */
  readonly refused: boolean;
  readonly nowMs: number;
}

const nothingRead = (cls: 'no-pool' | 'unknown', unread: MarketAnalysis['unread'], refused: boolean): MarketAnalysis => ({
  class: cls,
  unread,
  coverage: null,
  stampConflict: false,
  quietSince: null,
  overTraded: null,
  atPeak: null,
  order: [cls === 'no-pool' ? 'no-pool' : 'incomplete', ...(refused ? (['jupiter'] as const) : [])],
});

export function analyseRecord(record: RecordReading, input: AnalysisInput): MarketAnalysis {
  if (record.state === 'no-pool') return nothingRead('no-pool', null, input.refused);
  if (record.state !== 'read') return nothingRead('unknown', record.state, input.refused);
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

  // "Everything ever traded" needs every pool, every recent day, and no sign of trading that was not read.
  const { shown } = input;
  const overTraded =
    shown && coverage.complete && !facts.partial && !stampConflict && facts.firstTrade && facts.everTraded.volumeUsd.lt(shown.usd)
      ? { shownUsd: shown.usd, basis: shown.basis, tradedUsd: facts.everTraded.volumeUsd, since: facts.everTraded.whole ? null : facts.firstTrade.day }
      : null;

  const atPeakUsd = facts.peak && input.balance ? mul(input.balance, facts.peak.closeUsd) : null;
  const atPeak = facts.peak && atPeakUsd ? { usd: atPeakUsd, weekVolumeUsd: facts.peak.volumeUsd, exceedsVolume: facts.peak.volumeUsd.lt(atPeakUsd) } : null;

  const lead: RecordFact = cls === 'elsewhere' ? 'elsewhere' : cls === 'unknown' ? 'incomplete' : quietSince !== null ? 'quiet-since' : cls === 'trading' ? 'still-trading' : 'last-meaningful';
  // Within 10 % of the peak, either side: "at that price" is about what the row already shows. Unless that is more than the week
  // of the peak traded, which the row does not show.
  const near = facts.sincePeak !== null && !lt(NEAR, abs(facts.sincePeak.belowPercent));
  const there: Partial<Record<RecordFact, boolean>> = {
    'last-meaningful': last !== null && cls !== 'trading' && cls !== 'unknown',
    peak: facts.peak !== null && (!near || atPeak?.exceedsVolume === true),
    // "Since the peak" speaks of now, which a missing page cannot.
    'since-peak': facts.sincePeak !== null && !facts.partial && !near,
    'first-trade': facts.firstTrade !== null,
    coverage: true,
  };
  const rest = (['last-meaningful', 'peak', 'since-peak', 'first-trade', 'coverage'] as const).filter((fact) => there[fact] && fact !== lead);
  const beside = [...(overTraded ? (['more-than-traded'] as const) : []), ...(input.refused ? (['jupiter'] as const) : [])];
  return { class: cls, unread: null, coverage, stampConflict, quietSince, overTraded, atPeak, order: [lead, ...beside, ...rest] };
}
