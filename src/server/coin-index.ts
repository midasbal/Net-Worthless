// R-N2: what CoinGecko lists as a coin with a Solana address, as an index in this server instance (planning/NEXT_LEVEL.md). Built from
// one large answer, refreshed every six hours, one refresh at a time; a wallet check never makes an upstream request and never waits
// for one: with no index yet it says so and the browser asks again. Only positive facts come out of it: a mint CoinGecko lists, or
// another mint it lists under the same symbol and name. Never a match on the symbol alone.
import 'server-only';

import type { Mint } from '@core/address';
import { COIN_INDEX } from '@core/constants';
import type { Clock } from '@core/io';
import type { UntrustedText } from '@core/untrusted-text';

import type { ListedCoin } from './clients/coingecko-schemas';

export interface HeldToken {
  readonly mint: string;
  /** What CoinGecko calls it, or empty when it was not read: then only the mint can match. */
  readonly symbol: string;
  readonly name: string;
}

export interface Listed {
  readonly name: UntrustedText;
  readonly id: string | null;
}
export interface OtherListing extends Listed {
  readonly symbol: UntrustedText;
  readonly mint: Mint;
}
export interface TokenListing {
  readonly mint: string;
  /** This very mint is a coin CoinGecko lists. */
  readonly listed?: Listed;
  /** Another mint is, under this token's symbol and name. */
  readonly other?: OtherListing;
}

/** Symbols and names compare as letters and digits only, case and compatibility forms folded. */
export const matchKey = (text: string): string => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

interface Index {
  readonly byMint: ReadonlyMap<string, ListedCoin>;
  /** Symbol and name together, each non-empty: the coins that have both. */
  readonly byName: ReadonlyMap<string, readonly ListedCoin[]>;
  readonly loadedAt: number;
}

function build(coins: readonly ListedCoin[], loadedAt: number): Index {
  const byMint = new Map<string, ListedCoin>();
  const byName = new Map<string, ListedCoin[]>();
  for (const coin of coins) {
    if (byMint.has(coin.mint)) continue;
    byMint.set(coin.mint, coin);
    const [symbol, name] = [matchKey(coin.symbol), matchKey(coin.name)];
    if (symbol === '' || name === '') continue;
    const key = `${symbol}|${name}`;
    byName.set(key, [...(byName.get(key) ?? []), coin]);
  }
  return { byMint, byName, loadedAt };
}

export function createCoinIndex(deps: { readonly load: () => Promise<readonly ListedCoin[]>; readonly clock: Clock }) {
  let index: Index | null = null;
  let inFlight: Promise<void> | null = null;
  let retryAt = 0;

  /** Starts a refresh when one is due and none is running; never waits for it. */
  function warm(): void {
    const now = deps.clock.now();
    if (inFlight !== null || now < retryAt) return;
    if (index !== null && now - index.loadedAt < COIN_INDEX.refreshMs) return;
    inFlight = deps
      .load()
      .then((coins) => {
        index = build(coins, deps.clock.now());
      })
      .catch(() => {
        // The index kept is the one already held, if it is not too old; try again after a pause.
        retryAt = deps.clock.now() + COIN_INDEX.retryMs;
      })
      .finally(() => {
        inFlight = null;
      });
  }

  const current = (): Index | null => (index !== null && deps.clock.now() - index.loadedAt < COIN_INDEX.maxAgeMs ? index : null);

  return {
    warm,
    /** Null while there is no index to answer from (not loaded yet, or too old). */
    lookup(tokens: readonly HeldToken[]): readonly TokenListing[] | null {
      warm();
      const held = current();
      if (held === null) return null;
      return tokens.flatMap((token): TokenListing[] => {
        const exact = held.byMint.get(token.mint);
        if (exact) return [{ mint: token.mint, listed: { name: exact.name, id: exact.id } }];
        const [symbol, name] = [matchKey(token.symbol), matchKey(token.name)];
        if (symbol === '' || name === '') return [];
        // Several at other mints: the lowest address, so the same wallet always reads the same.
        const other = [...(held.byName.get(`${symbol}|${name}`) ?? [])].sort((a, b) => (a.mint < b.mint ? -1 : 1))[0];
        return other ? [{ mint: token.mint, other: { name: other.name, symbol: other.symbol, id: other.id, mint: other.mint } }] : [];
      });
    },
  };
}
export type CoinIndex = ReturnType<typeof createCoinIndex>;
