// R2.1: what CoinGecko says about a token, and what a holding is listed at (planning/R21_DESIGN.md). Pure. Every fact carries
// when it was fetched. The onchain price is per RAW token unit (measured on a scaled mint, 10 to 1), so a holding is valued from
// its raw amount, never from the amount a wallet shows.
import type { Mint } from './address';
import { PRICING, THRESHOLDS } from './constants';
import type { DisplayAmount, MarketDataState, TokenAccount } from './domain';
import { add, fromBaseUnits, fromInteger, lt, mul, type Decimal } from './money';
import type { UntrustedText } from './untrusted-text';

export interface PriceFact {
  readonly usd: Decimal;
  /** `old`: CoinGecko has no price for it by default; this one is from the last trade of an inactive pool. */
  readonly status: 'current' | 'old';
  /** Epoch seconds of the last trade behind this price; null when CoinGecko did not say (a price from its default answer). */
  readonly lastTradeAt: number | null;
}

export interface PoolFacts {
  readonly address: string;
  readonly name: UntrustedText;
  readonly createdAt: string | null;
  readonly reserveUsd: Decimal | null;
  readonly volume24hUsd: Decimal | null;
}

export interface TokenFacts {
  readonly name: UntrustedText;
  readonly symbol: UntrustedText;
  readonly imageUrl: string | null;
  readonly decimals: number;
  readonly totalReserveUsd: Decimal | null;
  readonly volume24hUsd: Decimal | null;
  readonly topPools: readonly PoolFacts[];
}

export type MarketReading =
  | { readonly marketData: 'read'; readonly token: TokenFacts; readonly price: PriceFact | null; readonly fetchedAt: number }
  | { readonly marketData: 'unlisted' | 'unreadable'; readonly fetchedAt: number }
  /** Its batch got no answer: nothing is known, which is not the same as unlisted. */
  | { readonly marketData: 'unchecked' };

export const UNCHECKED: MarketReading = { marketData: 'unchecked' };

/** A price is current if its pool traded within CoinGecko's own window for an active pool. No stamp is not "current". */
export const priceStatus = (lastTradeAt: number | null, nowMs: number): PriceFact['status'] => (lastTradeAt !== null && nowMs / 1000 - lastTradeAt <= PRICING.oldAfterSeconds ? 'current' : 'old');

/** The accounts of one mint that hold something. */
export interface HeldToken {
  readonly mint: Mint;
  readonly accounts: readonly [TokenAccount, ...TokenAccount[]];
  readonly raw: bigint;
  /** From the chain; null when the mint could not be read. */
  readonly decimals: number | null;
  /** What a wallet shows, which for a scaled or interest-bearing token is not raw / 10^decimals. Null when not computable. */
  readonly shown: { readonly value: Decimal; readonly basis: DisplayAmount['basis'] } | null;
}

export function holdingsOf(accounts: readonly TokenAccount[]): HeldToken[] {
  const byMint = new Map<Mint, [TokenAccount, ...TokenAccount[]]>();
  for (const account of accounts) {
    if (account.mint === null || account.amount === null || account.amount === 0n) continue;
    const list = byMint.get(account.mint);
    if (list) list.push(account);
    else byMint.set(account.mint, [account]);
  }
  return [...byMint].map(([mint, list]) => ({
    mint,
    accounts: list,
    raw: list.reduce((sum, a) => sum + (a.amount ?? 0n), 0n),
    decimals: list[0].decimals,
    shown: list.every((a) => a.display !== null) ? { value: list.slice(1).reduce((sum, a) => add(sum, (a.display as DisplayAmount).value), (list[0].display as DisplayAmount).value), basis: (list[0].display as DisplayAmount).basis } : null,
  }));
}

export interface ValuedHolding extends HeldToken {
  readonly marketData: MarketDataState;
  readonly reading: MarketReading;
  /** What CoinGecko lists the balance at: a current price only. */
  readonly listedValueUsd: Decimal | null;
  /** The balance at an old price: shown with its date, never added to what CoinGecko lists. */
  readonly oldValueUsd: Decimal | null;
  /** CoinGecko's decimals differ from the chain's (the chain's are used). */
  readonly decimalsMismatch: boolean;
}

export function valueHolding(holding: HeldToken, reading: MarketReading): ValuedHolding {
  const price = reading.marketData === 'read' ? reading.price : null;
  const value = price && holding.decimals !== null ? mul(fromBaseUnits(holding.raw, holding.decimals), price.usd) : null;
  return {
    ...holding,
    marketData: reading.marketData,
    reading,
    listedValueUsd: price?.status === 'current' ? value : null,
    oldValueUsd: price?.status === 'old' ? value : null,
    decimalsMismatch: reading.marketData === 'read' && holding.decimals !== null && reading.token.decimals !== holding.decimals,
  };
}

export interface Reserve {
  /** The token's total reserve, from the answer that carries its price. */
  readonly usd: Decimal | null;
  /** What its price-source pool is listed with, when the two cannot both be true. Shown beside it, never instead of it. */
  readonly otherUsd: Decimal | null;
}

const DISPUTE = fromInteger(BigInt(THRESHOLDS.reserveDisputeFactor));
const ONE_DOLLAR = fromInteger(1n);

/**
 * A pool holding more than ten times its token's whole reserve is a contradiction between two CoinGecko figures (R3.2, FB-35: a
 * look-alike token's $4.87 billion pool beside its $2 total). The total is used, so liquidity is never overstated.
 */
export function reserveOf(token: Pick<TokenFacts, 'totalReserveUsd' | 'topPools'>): Reserve {
  const usd = token.totalReserveUsd;
  const largest = token.topPools.reduce<Decimal | null>((most, p) => (p.reserveUsd && (!most || most.lt(p.reserveUsd)) ? p.reserveUsd : most), null);
  const disputed = usd !== null && largest !== null && !lt(largest, ONE_DOLLAR) && lt(mul(usd, DISPUTE), largest);
  return { usd, otherUsd: disputed ? largest : null };
}
