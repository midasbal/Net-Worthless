// R5.3: fallback mode, as one state a screen can ask (SPEC 11, planning/R53_DESIGN.md). Pure. With CoinGecko unavailable no
// CoinGecko data is shown, readings kept from before included, so no attribution is owed; paper values are Jupiter's, in a structure
// of their own that never enters "CoinGecko lists", the gap list or the share card.
import type { TokenAccount } from './domain';
import { ATTRIBUTION } from './constants';
import { FALLBACK_TEXT } from './copy/fallback';
import { holdingsOf, type MarketReading } from './market';
import { formatUsd, fromBaseUnits, mul, sum, type Decimal } from './money';

export interface CoinGeckoState {
  readonly unavailable: boolean;
  /** The pause is the hackathon key's end (the server says so). */
  readonly keyEnded: boolean;
}

const AVAILABLE: CoinGeckoState = { unavailable: false, keyEnded: false };

/** What this tab has learned from our own CoinGecko routes. Per tab, in memory: another server instance may say otherwise. */
export function createCoinGeckoStatus() {
  let state = AVAILABLE;
  return {
    state: (): CoinGeckoState => state,
    /** An error from a CoinGecko route: only `coingecko_unavailable` changes anything. */
    failed(code: string | undefined, reason?: string): void {
      if (code === 'coingecko_unavailable') state = { unavailable: true, keyEnded: reason === 'key-ended' };
    },
    /** A token batch was answered. It is never cached, so a server reached CoinGecko just now. */
    answered(): void {
      state = AVAILABLE;
    },
  };
}
export type CoinGeckoStatus = ReturnType<typeof createCoinGeckoStatus>;

export const fallbackView = (state: CoinGeckoState) => ({
  banner: state.unavailable ? FALLBACK_TEXT.banner(state.keyEnded) : null,
  burnOff: state.unavailable ? FALLBACK_TEXT.burnOff : null,
  attribution: { coingecko: state.unavailable ? null : ATTRIBUTION.coingecko, jupiter: ATTRIBUTION.jupiter },
});

export interface SolRate {
  readonly usd: Decimal;
  readonly source: 'coingecko' | 'jupiter';
}

/**
 * The SOL price behind every dollar figure of a sale value (SPEC 5): CoinGecko's `/simple/price` (`enrichment.solPrice`), and
 * Jupiter's only in fallback. Never the onchain wrapped-SOL row, which lags it (FB-37). Null when the chosen source has none:
 * nothing stands in, and the totals say the SOL price could not be read.
 */
export function solRate(state: CoinGeckoState, from: { readonly coingeckoSimple: Decimal | null; readonly jupiter: Decimal | null }): SolRate | null {
  const source = state.unavailable ? 'jupiter' : 'coingecko';
  const usd = source === 'jupiter' ? from.jupiter : from.coingeckoSimple;
  return usd ? { usd, source } : null;
}

/** The CoinGecko data a screen may show. */
export const shownReadings = (readings: ReadonlyMap<string, MarketReading>, state: CoinGeckoState): ReadonlyMap<string, MarketReading> => (state.unavailable ? new Map() : readings);

export interface JupiterPrices {
  /** Dollars a whole token, for the mints Jupiter prices. It leaves others out. */
  readonly usd: ReadonlyMap<string, Decimal>;
  /** Mints whose request got no answer: nothing is known, which is not "no price". */
  readonly unanswered: ReadonlySet<string>;
}

export interface JupiterValues {
  /** One line per token held: its value at Jupiter's price, or why there is none. Never zero for "unknown". */
  readonly rows: ReadonlyMap<string, { readonly usd: Decimal | null; readonly text: string }>;
  /** The values alone: the order in which to ask for quotes. */
  readonly values: ReadonlyMap<string, Decimal>;
  /** Null when Jupiter priced nothing held. */
  readonly total: { readonly usd: Decimal; readonly priced: number; readonly held: number; readonly text: string } | null;
}

export function jupiterValues(accounts: readonly TokenAccount[], prices: JupiterPrices): JupiterValues {
  const held = holdingsOf(accounts);
  const rows = new Map<string, { usd: Decimal | null; text: string }>();
  const values = new Map<string, Decimal>();
  for (const { mint, raw, decimals } of held) {
    const price = prices.usd.get(mint);
    const usd = price && decimals !== null ? mul(fromBaseUnits(raw, decimals), price) : null;
    if (usd) values.set(mint, usd);
    const none = prices.unanswered.has(mint) || decimals === null ? FALLBACK_TEXT.notRead : FALLBACK_TEXT.noPrice;
    rows.set(mint, { usd, text: usd ? FALLBACK_TEXT.price(formatUsd(usd, 'half-up')) : none });
  }
  const usd = sum([...values.values()]);
  const total = values.size === 0 ? null : { usd, priced: values.size, held: held.length, text: FALLBACK_TEXT.total(formatUsd(usd, 'half-up'), values.size, held.length) };
  return { rows, values, total };
}
