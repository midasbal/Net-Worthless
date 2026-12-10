// R2.1: what CoinGecko says about a token, and what a holding is listed at (planning/R21_DESIGN.md). Pure. Every fact carries
// when it was fetched. The onchain price is per RAW token unit (measured on a scaled mint, 10 to 1), so a holding is valued from
// its raw amount, never from the amount a wallet shows.
import type { Mint } from './address';
import { PRICING } from './constants';
import type { DisplayAmount, MarketDataState, TokenAccount } from './domain';
import { add, fromBaseUnits, mul, type Decimal } from './money';
import type { UntrustedText } from './untrusted-text';

export interface PriceFact {
  readonly usd: Decimal;
  /** `old`: CoinGecko has no price for it by default; this one is from the last trade of an inactive pool. */
  readonly status: 'current' | 'old';
  /** Epoch seconds of the last trade behind this price; null when CoinGecko did not say (a price from its default answer). */
  readonly lastTradeAt: number | null;
  /** Absent: the price of the token's own pool. `reference`: CoinGecko's reference price (SOL, wrapped SOL, USDC, USDT; SPEC 4.2). */
  readonly source?: 'reference';
}

export interface PoolFacts {
  readonly address: string;
  readonly name: UntrustedText;
  readonly createdAt: string | null;
  /** Both sides of the pool together, the token's own unsold supply included. */
  readonly reserveUsd: Decimal | null;
  readonly volume24hUsd: Decimal | null;
  /** The money on the other side: what a sale of this token could draw on. Null when it is not SOL, USDC or USDT, or unknown. */
  readonly money: PoolMoney | null;
  /** What the pool pairs the token with: `token` when it is another token rather than SOL, USDC or USDT. Absent or `unknown`: not known. */
  readonly otherSide?: 'money' | 'token' | 'unknown';
}

export interface PoolMoney {
  readonly asset: 'SOL' | 'USDC' | 'USDT';
  readonly usd: Decimal;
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

/**
 * A reading of SOL, wrapped SOL, USDC or USDT, priced at CoinGecko's reference price instead of a pool's (SPEC 4.2, FB-37). The
 * pool no longer sets the price, so the facts about it are dropped. With no reference price nothing is known, and the pool's
 * figure never stands in.
 */
export function referenceReading(reading: Extract<MarketReading, { marketData: 'read' }>, usd: Decimal | undefined): MarketReading {
  if (!usd) return UNCHECKED;
  return { ...reading, token: { ...reading.token, totalReserveUsd: null, volume24hUsd: null, topPools: [] }, price: { usd, status: 'current', lastTradeAt: null, source: 'reference' } };
}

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

/**
 * The money on the other side of the pool behind the price (R3.3). CoinGecko's `total_reserve_in_usd` is documented as the token's
 * own side but does not behave so (FB-36), and a pool's `reserve_in_usd` counts the token's own supply (FB-35): neither is shown.
 */
export const poolMoney = (token: Pick<TokenFacts, 'topPools'>): PoolMoney | null => token.topPools[0]?.money ?? null;
