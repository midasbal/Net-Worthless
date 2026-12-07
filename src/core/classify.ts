// R2.4: classification, stage 1 (SPEC 4.2 and 7; planning/R24_DESIGN.md, R25_DESIGN.md). Pure: one status for each holding, from
// the quote that counts for it (`effectiveQuote`, which the totals use too), so a status and "could sell" cannot disagree.
// `NoMarket` is not assigned here: only the burn gate can (R3.5).
import type { Mint } from './address';
import { analyzeAccount, rentNote, transferBlocks, type TransferBlock } from './closability';
import type { QuoteResult, Status, TokenAccount } from './domain';
import { holdingsOf, valueHolding, UNCHECKED, type MarketReading, type ValuedHolding } from './market';
import { effectiveQuote, movableAccounts, saleNotHere, SOL_MINT, transferFeeOn } from './sellable';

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
  /** `NoMarket` is never assigned by `classify`: only stage 2, on the burn gate's verdict (`classifyChecked`). */
  readonly status: Exclude<Status, 'Empty'>;
  readonly why: StatusReason | null;
  /** Burning, apart from the status: possible if the burn gate allows it (R3.4), or never (R1.2). */
  readonly burn: 'if-gate-allows' | 'never';
  /** What stops some or all of the tokens from moving. */
  readonly transferBlocks: readonly TransferBlock[];
  /** Account notes: rent that cannot be recovered, in plain words. */
  readonly rentNotes: readonly string[];
  readonly flags: HoldingFlags;
  /** The quote that counts; one the holding is not quotable for is not carried. */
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

function verdict(quote: QuoteResult): Verdict {
  switch (quote.kind) {
    case 'ok':
      return { status: 'Sellable', why: null };
    case 'noQuote':
      return { status: 'CantSellNow', why: quote.scope === 'atAnySize' ? 'no-quote' : 'not-at-once' };
    case 'pending':
      return { status: 'Unquoted', why: 'waiting' };
    case 'error':
      return { status: 'Unquoted', why: 'error' };
    case 'skipped':
      switch (quote.reason) {
        case 'cannot-move':
          return { status: 'Blocked', why: null };
        case 'dust':
          return { status: 'Dust', why: null };
        case 'collectible':
          return { status: 'Collectible', why: null };
        case 'unlisted':
          return { status: 'CantSellNow', why: 'unlisted' };
        case 'zero-reserve':
          return { status: 'CantSellNow', why: 'empty-pool' };
      }
  }
}

export function classify(accounts: readonly TokenAccount[], readings: ReadonlyMap<string, MarketReading>, quotes: ReadonlyMap<string, QuoteResult>): Classification {
  const holdings = holdingsOf(accounts).map((held): ClassifiedHolding => {
    const holding = valueHolding(held, readings.get(held.mint) ?? UNCHECKED);
    const quote = effectiveQuote(holding, quotes);
    return {
      ...holding,
      ...verdict(quote),
      burn: holding.accounts.some((a) => analyzeAccount(a).closability.kind === 'burn-close') ? 'if-gate-allows' : 'never',
      transferBlocks: [...new Set(holding.accounts.flatMap(transferBlocks))],
      rentNotes: [...new Set(holding.accounts.flatMap((a) => rentNote(a) ?? []))],
      flags: {
        token2022: holding.accounts.some((a) => a.program === 'token-2022'),
        unlisted: holding.marketData === 'unlisted',
        collectible: holding.decimals === 0,
        approximate: transferFeeOn(holding.raw, holding.accounts[0]?.mintExtensions ?? []) > 0n,
        wrappedSol: holding.mint === (SOL_MINT as Mint),
        saleNotHere: saleNotHere(movableAccounts(holding)),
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
