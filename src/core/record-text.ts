// R3.3: a market record as sentences (SPEC 8.3). The analysis decides which facts there are and in what order; this words each from
// the templates in `copy/record`, with figures through `money`. It adds nothing of its own.
import { RECORD } from './copy/record';
import type { MarketAnalysis, RecordFact, RecordReading } from './market-analysis';
import type { MarketFacts } from './market-record';
import { formatDecimal, formatPriceUsd, formatUsd, fromInteger, isZero, lt, parseDecimal, roundSignificant, sub, ZERO, type Decimal } from './money';

export interface RecordLine {
  readonly fact: RecordFact;
  readonly text: string;
}

export interface RecordTextInput {
  readonly record: RecordReading;
  readonly analysis: MarketAnalysis;
  /** The holding, in whole tokens (for the peak). */
  readonly balance: Decimal | null;
  /** CoinGecko's own last-trade time (epoch seconds), from pricing. */
  readonly stamp: number | null;
  /** Jupiter's refusal, with when it was asked (epoch ms); null when it did not refuse. */
  readonly refusal: { readonly kind: 'no-quote' | 'not-at-once'; readonly at: number } | null;
  /** When the record was read (epoch ms). */
  readonly asOfMs: number;
}

const day = (seconds: number): string => new Date(seconds * 1000).toISOString().slice(0, 10);
const count = (n: number): string => formatDecimal(fromInteger(BigInt(n)), { places: 0, rounding: 'down' });
const tokens = (balance: Decimal): string => (lt(balance, parseDecimal('1')) ? formatPriceUsd(balance).slice(1) : formatDecimal(balance, { places: 2, rounding: 'down', trim: true }));
/** "about $11,900": three figures. */
const about = (value: Decimal): string => {
  const rounded = roundSignificant(value, 3);
  return lt(rounded, parseDecimal('100')) ? formatUsd(rounded, 'half-up') : `$${formatDecimal(rounded, { places: 0, rounding: 'half-up' })}`;
};
/** Closer than a twentieth of a percent reads as "at". */
const LEVEL = parseDecimal('0.05');

function scopeOf({ coverage }: MarketAnalysis): string {
  if (!coverage) return '';
  const listed = coverage.more ? RECORD.scope.twentyOrMore : count(coverage.listed);
  if (!coverage.complete) return RECORD.scope.checked(count(coverage.checked), coverage.checked === 1, listed);
  return coverage.listed === 1 ? RECORD.scope.onePool : RECORD.scope.allPools(listed);
}

function word(fact: RecordFact, input: RecordTextInput, facts: MarketFacts | null): string | null {
  const { analysis, stamp, refusal } = input;
  const asOf = day(input.asOfMs / 1000);
  const scope = scopeOf(analysis);
  switch (fact) {
    case 'no-pool':
      return RECORD.noPool(asOf);
    case 'incomplete':
      if (analysis.unread === 'unreadable') return RECORD.unreadable(asOf);
      if (analysis.unread === 'unavailable') return RECORD.unavailable(asOf);
      if (analysis.unread === 'limit') return RECORD.limit(asOf);
      if (analysis.unread === 'too-many-pools') return RECORD.tooManyPools(asOf);
      return RECORD.partRead(asOf);
    case 'jupiter': {
      if (!refusal) return null;
      const on = day(refusal.at / 1000);
      return refusal.kind === 'no-quote' ? RECORD.jupiterNoQuote(on) : RECORD.jupiterNotAtOnce(on);
    }
    default:
      break;
  }
  if (!facts || !analysis.coverage) return null;
  switch (fact) {
    case 'quiet-since':
      return analysis.quietSince === null ? null : RECORD.quietSince(day(analysis.quietSince), scope);
    case 'still-trading':
      return RECORD.stillTrading(formatUsd(facts.recent.volumeUsd, 'half-up'), count(facts.recent.days), facts.recent.days === 1, asOf, scope);
    case 'elsewhere':
      return stamp === null || facts.lastTrade === null ? null : RECORD.elsewhere(day(stamp), day(facts.lastTrade));
    case 'more-than-traded': {
      const over = analysis.overTraded;
      if (!over) return null;
      const shown = formatUsd(over.shownUsd, 'half-up');
      return over.since === null
        ? RECORD.moreThanTraded(shown, over.basis, scope, about(over.tradedUsd), asOf)
        : RECORD.moreThanTradedSince(shown, over.basis, scope, day(over.since), about(over.tradedUsd), asOf);
    }
    case 'last-meaningful': {
      const last = facts.lastMeaningfulDay === null ? RECORD.neverMeaningful(scope, asOf) : RECORD.lastMeaningful(day(facts.lastMeaningfulDay), scope);
      return stamp === null ? last : `${last} ${RECORD.stamp(day(stamp))}`;
    }
    case 'peak': {
      if (!facts.peak) return null;
      const said = [RECORD.peak(formatPriceUsd(facts.peak.closeUsd), day(facts.peak.to))];
      const { atPeak } = analysis;
      // What could be had is rounded down.
      if (atPeak && input.balance) said.push(RECORD.atPeak(tokens(input.balance), formatUsd(atPeak.usd, 'down')));
      if (atPeak?.exceedsVolume) said.push(RECORD.overWeek(formatUsd(atPeak.weekVolumeUsd, 'half-up'), scope));
      return said.join(' ');
    }
    case 'since-peak': {
      const since = facts.sincePeak;
      if (!since) return null;
      const [on, close] = [day(since.day), formatPriceUsd(since.closeUsd)];
      const gap = lt(since.belowPercent, ZERO) ? sub(ZERO, since.belowPercent) : since.belowPercent;
      if (isZero(gap) || lt(gap, LEVEL)) return RECORD.sincePeak.at(on, close);
      const percent = formatDecimal(gap, { places: 1, rounding: 'half-up' });
      return lt(since.belowPercent, ZERO) ? RECORD.sincePeak.above(on, close, percent) : RECORD.sincePeak.under(on, close, percent);
    }
    case 'first-trade':
      return facts.firstTrade ? RECORD.firstTrade(day(facts.firstTrade.day), facts.firstTrade.orEarlier, count(facts.tradingDays), facts.tradingDays === 1, scope) : null;
    case 'coverage': {
      const { coverage } = analysis;
      const listed = coverage.more ? RECORD.scope.twentyOrMore : count(coverage.listed);
      return RECORD.coverage(listed, !coverage.more && coverage.listed === 1, count(coverage.checked), asOf);
    }
  }
}

export function renderRecord(input: RecordTextInput): readonly RecordLine[] {
  const facts = input.record.state === 'read' ? input.record.facts : null;
  return input.analysis.order.flatMap((fact) => {
    const text = word(fact, input, facts);
    return text === null ? [] : [{ fact, text }];
  });
}
