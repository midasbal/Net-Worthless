// R2.2: which holdings to quote, in what order, for what amount, and what a quote is worth (planning/R22_DESIGN.md). Pure.
// The rule throughout: what a user could get is never overstated.
import type { Mint } from './address';
import { analyzeAccount } from './closability';
import { THRESHOLDS } from './constants';
import type { QuoteResult, SkipReason, TokenAccount } from './domain';
import { poolMoney, type HeldToken, type ValuedHolding } from './market';
import { baseUnits, fromBaseUnits, isZero, lt, mul, parseDecimal, SOL_DECIMALS, U64_MAX, type Decimal } from './money';
import type { MintExtensionData } from './solana';

export const SOL_MINT = 'So11111111111111111111111111111111111111112';

export interface QuoteJob {
  readonly mint: Mint;
  /** The movable raw balance. */
  readonly amount: bigint;
  /** The mint's extensions, for the token's own fee on whatever part of the balance is quoted. */
  readonly extensions: readonly MintExtensionData[];
}

/**
 * The fee a Token-2022 mint takes when `amount` moves: the larger of its two settings (which one is in force depends on the epoch),
 * rounded up and capped at that setting's maximum, as the token program does it.
 */
export function transferFeeOn(amount: bigint, extensions: readonly MintExtensionData[]): bigint {
  const config = extensions.find((e) => e.kind === 'transferFeeConfig');
  if (!config) return 0n;
  const under = (f: { readonly basisPoints: number; readonly maximumFee: bigint }) => {
    const fee = (amount * BigInt(f.basisPoints) + 9_999n) / 10_000n;
    return fee > f.maximumFee ? f.maximumFee : fee;
  };
  const [older, newer] = [under(config.older), under(config.newer)];
  const fee = older > newer ? older : newer;
  return fee > amount ? amount : fee;
}

/** The quote's out amount, less the share of it the transfer fee would keep from arriving. Rounded down. */
export const sellableLamports = (quotedOut: bigint, amount: bigint, fee: bigint): bigint => (amount === 0n ? 0n : (quotedOut * (amount - fee)) / amount);

/** In USD at CoinGecko's SOL price, exact; round down to show it. */
export const lamportsUsd = (value: bigint, solUsd: Decimal): Decimal => mul(fromBaseUnits(value, SOL_DECIMALS), solUsd);

/** The accounts whose balance could be moved in a sale: not frozen, paused or non-transferable (wrapped SOL is SOL). */
export const movableAccounts = (holding: HeldToken): readonly TokenAccount[] => holding.accounts.filter((a) => a.isNative || analyzeAccount(a).sale.kind !== 'none');

/** The sentence when none of what could move is offered for sale by this app (SPEC 4.6); null otherwise. */
export function saleNotHere(movable: readonly TokenAccount[]): string | null {
  const sales = movable.map((a) => analyzeAccount(a).sale);
  const [first] = sales;
  return first?.kind === 'not-here' && sales.every((s) => s.kind === 'not-here') ? first.sentence : null;
}

const DUST = parseDecimal(THRESHOLDS.dustUsd);
/** Worth under $0.05 at the current price, or at the old one: not quoted (SPEC 4.2). */
export const isDust = (holding: Pick<ValuedHolding, 'listedValueUsd' | 'oldValueUsd'>): boolean => {
  const value = holding.listedValueUsd ?? holding.oldValueUsd;
  return value !== null && lt(value, DUST);
};

export interface QuotePlan {
  /** In the order to ask. */
  readonly jobs: readonly QuoteJob[];
  /** What is not asked, and why. */
  readonly skipped: ReadonlyMap<Mint, QuoteResult>;
}

/**
 * Order: current prices, largest first; then old prices, largest first; then what CoinGecko could not price; unlisted only when
 * asked for (the burn step), last.
 */
/** An unlisted token with no decimals: a collectible, which this app does not value (it checks token markets). Never quoted. */
export const isUnlistedCollectible = (holding: Pick<ValuedHolding, 'marketData' | 'decimals'>): boolean => holding.marketData === 'unlisted' && holding.decimals === 0;

/**
 * Why a holding's quote does not count, from what is known of the holding itself; null if it does. The planner, the totals (R2.3)
 * and the statuses (R2.4) all ask here, so a status and "could sell" cannot disagree.
 */
export function notQuotable(holding: ValuedHolding): 'cannot-move' | 'dust' | 'collectible' | null {
  if (movableAccounts(holding).length === 0) return 'cannot-move';
  if (isDust(holding)) return 'dust';
  return isUnlistedCollectible(holding) ? 'collectible' : null;
}

/** The quote that counts for a holding: what was answered, unless the holding itself is not quotable. */
export function effectiveQuote(holding: ValuedHolding, quotes: ReadonlyMap<string, QuoteResult>): QuoteResult {
  const reason = notQuotable(holding);
  return reason ? { kind: 'skipped', reason } : (quotes.get(holding.mint) ?? { kind: 'pending' });
}

export function planQuotes(holdings: readonly ValuedHolding[], options: { readonly unlisted?: boolean; readonly orderBy?: ReadonlyMap<string, Decimal> } = {}): QuotePlan {
  const skipped = new Map<Mint, QuoteResult>();
  const tiers: { job: QuoteJob; value: Decimal | null }[][] = [[], [], [], []];
  const skip = (mint: Mint, reason: SkipReason) => skipped.set(mint, { kind: 'skipped', reason });
  for (const holding of holdings) {
    const movable = movableAccounts(holding);
    const total = movable.reduce((sum, a) => sum + (a.amount ?? 0n), 0n);
    const amount = total > U64_MAX ? U64_MAX : total;
    // `orderBy` (Jupiter's values, in fallback) only orders: nothing is skipped or called dust on it.
    const value = holding.listedValueUsd ?? holding.oldValueUsd ?? options.orderBy?.get(holding.mint) ?? null;
    // No reserve at all, unless the pool behind the price holds money after all: then Jupiter is asked.
    const token = holding.reading.marketData === 'read' ? holding.reading.token : null;
    const money = token ? poolMoney(token) : null;
    const reason = notQuotable(holding);
    if (reason) skip(holding.mint, reason);
    else if (token?.totalReserveUsd && isZero(token.totalReserveUsd) && !(money && !isZero(money.usd)) && holding.mint !== SOL_MINT) skip(holding.mint, 'zero-reserve');
    else if (holding.marketData === 'unlisted' && !options.unlisted) skip(holding.mint, 'unlisted');
    else {
      const job = { mint: holding.mint, amount: baseUnits(amount), extensions: movable[0]?.mintExtensions ?? [] };
      const tier = holding.listedValueUsd ? 0 : holding.oldValueUsd ? 1 : holding.marketData === 'unlisted' ? 3 : 2;
      tiers[tier]?.push({ job, value });
    }
  }
  // Those with a value first, largest first.
  const largestFirst = (a: { value: Decimal | null; job: QuoteJob }, b: { value: Decimal | null; job: QuoteJob }) => (a.value && b.value ? b.value.cmp(a.value) : a.value ? -1 : b.value ? 1 : 0) || (a.job.mint < b.job.mint ? -1 : 1);
  return { jobs: tiers.flatMap((tier) => tier.sort(largestFirst).map((t) => t.job)), skipped };
}
