// R3.5: classification, stage 2 (SPEC 4.2, 6; planning/R35_DESIGN.md). A "can't sell now" row becomes "No market" only on the burn
// gate's own verdict, so never before CoinGecko's pools were read; everything else keeps the status stage 1 gave it.
import { classify, type Classification, type ClassifiedHolding } from './classify';
import { MARKET_RECORD } from './constants';
import { CHECKED_ROW, KEEP_REASON } from './copy/gate';
import type { QuoteResult, TokenAccount } from './domain';
import { madeByGate } from './gate';
import type { GateVerdict } from './gate/evaluator';
import { holdingsOf, type MarketReading } from './market';

export interface CheckedHolding extends ClassifiedHolding {
  /** The burn step's verdict on this token; null when it was not checked. */
  readonly check: GateVerdict | null;
}

export interface CheckedClassification extends Omit<Classification, 'holdings'> {
  readonly holdings: readonly CheckedHolding[];
}

/**
 * The screen's quotes with the burn step's laid over them (A3: that is when an unlisted token is first asked): an answer for the
 * amount held now, if it is the newer one. The totals and the statuses take this same map, so they cannot disagree.
 */
export function withCheckedQuotes(accounts: readonly TokenAccount[], quotes: ReadonlyMap<string, QuoteResult>, checks: ReadonlyMap<string, GateVerdict>): ReadonlyMap<string, QuoteResult> {
  const merged = new Map(quotes);
  const held = new Map(holdingsOf(accounts).map((h) => [h.mint as string, h.raw]));
  const at = (q: QuoteResult | undefined) => (q?.kind === 'ok' || q?.kind === 'noQuote' ? q.quotedAt : null);
  for (const [mint, { quote }] of checks) {
    if (!quote || held.get(mint) !== quote.amount) continue;
    const asked = at(quote.result);
    if (asked !== null && asked >= (at(merged.get(mint)) ?? 0)) merged.set(mint, quote.result);
  }
  return merged;
}

/** The gate made every approval, they cover every account at what it holds now, and the check is not old. */
function approvedNow(holding: ClassifiedHolding, check: GateVerdict, nowMs: number): boolean {
  const checkedAt = check.evidence.quotedAt;
  if (check.kind !== 'eligible' || checkedAt === null || nowMs - checkedAt >= MARKET_RECORD.gateEvidenceCacheMs) return false;
  const covered = (a: TokenAccount) => check.approvals.some((p) => madeByGate(p) && p.account === a.address && p.mint === holding.mint && p.rawAmount === a.amount);
  return holding.accounts.every(covered);
}

export function classifyChecked(accounts: readonly TokenAccount[], readings: ReadonlyMap<string, MarketReading>, quotes: ReadonlyMap<string, QuoteResult>, checks: ReadonlyMap<string, GateVerdict>, nowMs: number): CheckedClassification {
  const stage1 = classify(accounts, readings, withCheckedQuotes(accounts, quotes, checks));
  const holdings = stage1.holdings.map((holding): CheckedHolding => {
    const check = checks.get(holding.mint) ?? null;
    const promoted = check !== null && holding.status === 'CantSellNow' && holding.why === 'no-quote' && approvedNow(holding, check, nowMs);
    return { ...holding, ...(promoted ? { status: 'NoMarket' as const, why: null } : {}), check };
  });
  return { ...stage1, holdings };
}

/** The sentence a checked row adds; null where the check has nothing to add. */
export function checkedRowText(holding: CheckedHolding): string | null {
  const checkedAt = holding.check?.evidence.quotedAt ?? null;
  // Said whatever Jupiter answered, except beside a sale: it tells the holder where the money may be.
  if (holding.status !== 'Sellable' && holding.check?.kind === 'keep' && holding.check.reasons.includes('program-minted')) return KEEP_REASON['program-minted'];
  if (holding.status === 'NoMarket' && checkedAt !== null) return CHECKED_ROW.noMarket(new Date(checkedAt).toISOString().slice(0, 10));
  return holding.status === 'CantSellNow' && holding.why === 'no-quote' && holding.check?.kind === 'keep' ? CHECKED_ROW.unclear : null;
}
