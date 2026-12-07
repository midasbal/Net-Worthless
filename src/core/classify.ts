// R2.4: classification, stage 1 (SPEC 4.2 and 7; planning/R24_DESIGN.md). Pure: one status for each holding, by ordered rules,
// from what the chain, CoinGecko and Jupiter said. `NoMarket` is not assigned here: only the burn gate can (R3.5).
import type { Mint } from './address';
import { analyzeAccount, holdingBlockers } from './closability';
import type { BlockedReason, QuoteResult, Status, TokenAccount } from './domain';
import { holdingsOf, valueHolding, UNCHECKED, type MarketReading, type ValuedHolding } from './market';
import { isDust, movableAccounts, saleNotHere, SOL_MINT, transferFeeOn } from './sellable';

/** Why a holding "can't sell now" or has no quote. The screen must say it: some of these never asked Jupiter. */
export type StatusReason =
  /** Jupiter refused the amount outright. */
  | 'no-quote'
  /** Jupiter has a market for less than this. */
  | 'not-at-once'
  /** CoinGecko does not list it; it is quoted when the burn step asks. */
  | 'unlisted'
  /** CoinGecko reports no reserve in any pool; Jupiter was not asked. */
  | 'empty-pool'
  /** The token cannot be transferred. */
  | 'cannot-transfer'
  | 'waiting'
  | 'error';

/** Beside the status, never part of it (SPEC 7). */
export interface HoldingFlags {
  readonly token2022: boolean;
  readonly unlisted: boolean;
  /** Decimals 0: a possible collectible or credential, never burned. */
  readonly collectible: boolean;
  /** The token takes a transfer fee, so a sale figure is approximate. */
  readonly approximate: boolean;
  /** Native wrapped SOL: shown, and offered no action. */
  readonly wrappedSol: boolean;
  /** Sellable elsewhere, not offered here: the sentence saying why. */
  readonly saleNotHere: string | null;
}

export interface ClassifiedHolding extends ValuedHolding {
  readonly status: Exclude<Status, 'NoMarket' | 'Empty'>;
  readonly why: StatusReason | null;
  /** What holds some or all of the balance where it is. */
  readonly blockedReasons: readonly BlockedReason[];
  readonly flags: HoldingFlags;
  readonly quote: QuoteResult;
}

export interface Classification {
  readonly holdings: readonly ClassifiedHolding[];
  /** Accounts with nothing in them that can be closed, or are wrapped SOL. */
  readonly empty: readonly TokenAccount[];
  /** Accounts with nothing in them that cannot be closed, and accounts that could not be read. */
  readonly blocked: readonly TokenAccount[];
}

type Verdict = Pick<ClassifiedHolding, 'status' | 'why'>;

function verdict(holding: ValuedHolding, movable: boolean, allStuck: boolean, quote: QuoteResult): Verdict {
  if (allStuck) return { status: 'Blocked', why: null };
  if (isDust(holding)) return { status: 'Dust', why: null };
  // Known from the chain alone: no quote could change it.
  if (!movable) return { status: 'CantSellNow', why: 'cannot-transfer' };
  switch (quote.kind) {
    case 'ok':
      return { status: 'Sellable', why: null };
    case 'noQuote':
      return { status: 'CantSellNow', why: quote.scope === 'atAnySize' ? 'no-quote' : 'not-at-once' };
    case 'skipped':
      if (quote.reason === 'unlisted') return { status: 'CantSellNow', why: 'unlisted' };
      if (quote.reason === 'zero-reserve') return { status: 'CantSellNow', why: 'empty-pool' };
      // "dust" and "cannot-move" were decided above from the same facts; a stale skip is simply not answered yet.
      return { status: 'Unquoted', why: 'waiting' };
    case 'pending':
      return { status: 'Unquoted', why: 'waiting' };
    case 'error':
      return { status: 'Unquoted', why: 'error' };
  }
}

export function classify(accounts: readonly TokenAccount[], readings: ReadonlyMap<string, MarketReading>, quotes: ReadonlyMap<string, QuoteResult>): Classification {
  const holdings = holdingsOf(accounts).map((held): ClassifiedHolding => {
    const holding = valueHolding(held, readings.get(held.mint) ?? UNCHECKED);
    const movable = movableAccounts(holding);
    const blockers = holding.accounts.map(holdingBlockers);
    const quote = quotes.get(holding.mint) ?? { kind: 'pending' };
    return {
      ...holding,
      ...verdict(
        holding,
        movable.length > 0,
        blockers.every((b) => b.length > 0),
        quote,
      ),
      blockedReasons: [...new Set(blockers.flat())],
      flags: {
        token2022: holding.accounts.some((a) => a.program === 'token-2022'),
        unlisted: holding.marketData === 'unlisted',
        collectible: holding.decimals === 0,
        approximate: transferFeeOn(holding.raw, holding.accounts[0]?.mintExtensions ?? []) > 0n,
        wrappedSol: holding.mint === (SOL_MINT as Mint),
        saleNotHere: saleNotHere(movable),
      },
      quote,
    };
  });
  const empty: TokenAccount[] = [];
  const blocked: TokenAccount[] = [];
  for (const account of accounts) {
    if (account.mint !== null && account.amount !== null && account.amount > 0n) continue; // part of a holding
    (account.amount === null || analyzeAccount(account).closability.kind === 'blocked' ? blocked : empty).push(account);
  }
  return { holdings, empty, blocked };
}
