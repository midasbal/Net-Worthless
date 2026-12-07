// R4.2: what has to be typed before a token is burned (SPEC 4.5, A15; planning/R42_DESIGN.md). Pure. Typing shows that the person
// knows which token they are destroying, so the text is the token's symbol only when that symbol says which one it is.
import type { Mint } from './address';
import type { UntrustedText } from './untrusted-text';

export interface ConsentToken {
  readonly mint: Mint;
  /** CoinGecko's symbol; null for an unlisted token, whose symbol nothing vouches for. */
  readonly symbol: UntrustedText | null;
  /** From the burn gate: worth $1 or more, or of unknown value, which every unlisted token is. */
  readonly typed: boolean;
}

/** Null: the tick is enough. */
export type RequiredText = { readonly kind: 'symbol' | 'mint'; readonly text: string } | null;

/** Unicode NFKC, case-insensitive (A15). */
const normalised = (text: string): string => text.normalize('NFKC').trim().toLowerCase();
const PRINTABLE_ASCII = /^[\x20-\x7e]+$/;

/** The shortest of the last four, the last eight or the whole address that no other ticked token ends with. */
function ending(mint: string, others: readonly string[]): string {
  for (const length of [4, 8]) if (!others.some((o) => o.endsWith(mint.slice(-length)))) return mint.slice(-length);
  return mint;
}

/**
 * For each ticked token, what to type. `held` is every token of the wallet with the symbol CoinGecko gives it: a symbol another of
 * them also has does not say which one is meant.
 */
export function requiredTexts(ticked: readonly ConsentToken[], held: readonly { readonly mint: Mint; readonly symbol: UntrustedText | null }[]): ReadonlyMap<Mint, RequiredText> {
  const shared = (token: ConsentToken, symbol: string) => [...held, ...ticked].some((h) => h.mint !== token.mint && h.symbol !== null && normalised(h.symbol) === normalised(symbol));
  return new Map(
    ticked.map((token): [Mint, RequiredText] => {
      if (!token.typed) return [token.mint, null];
      const { symbol } = token;
      // Checked before normalising: full-width or look-alike letters are not the letters a person would type.
      if (symbol !== null && PRINTABLE_ASCII.test(symbol) && !shared(token, symbol)) return [token.mint, { kind: 'symbol', text: symbol }];
      return [token.mint, { kind: 'mint', text: ending(token.mint, ticked.filter((t) => t.mint !== token.mint).map((t) => t.mint)) }];
    }),
  );
}

/** Whether what was typed is what was asked. Mint addresses are case-sensitive, symbols are not. */
export function typedMatches(required: RequiredText, typed: string | undefined): boolean {
  if (required === null) return true;
  if (typed === undefined) return false;
  return required.kind === 'symbol' ? normalised(typed) === normalised(required.text) : typed.normalize('NFKC').trim() === required.text;
}
