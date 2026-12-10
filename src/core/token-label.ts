// What a screen may call a token: CoinGecko's symbol when it is plain and short, else the shortened address, never a raw 44-character
// mint. The same plainness rule as the share card's (decision E); the card adds its own banned words and duplicate check on top.
import { shortAddress } from './address';
import { SOL_MINT } from './sellable';

export const SYMBOL = /^[A-Za-z0-9$]{1,10}$/;

/** A symbol that is plain (letters, digits and $, one to ten) and not a claim to be SOL for a mint that is not SOL; else null. */
export function plainSymbol(symbol: string | null | undefined, mint: string): string | null {
  if (!symbol || !SYMBOL.test(symbol)) return null;
  return symbol.toLowerCase() === 'sol' && mint !== SOL_MINT ? null : symbol;
}

/** The name to show for a token in a sentence: its plain symbol, else its shortened address. */
export const tokenLabel = (mint: string, symbol: string | null | undefined): string => plainSymbol(symbol, mint) ?? shortAddress(mint);
