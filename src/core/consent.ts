// R4.2: what has to be typed before a token is burned (SPEC 4.5, A15; planning/R42_DESIGN.md). Pure. Typing shows that the person
// knows which token they are destroying, so the text is the token's symbol only when that symbol says which one it is.
// R4.3: the one place a `ConsentedBurn` is made, and a transaction is planned from nothing else. The type shows that this check ran
// on the gate's own facts; it cannot show who did the typing.
import type { Mint } from './address';
import type { Brand } from './brand';
import { usableApproval, type GateApproved } from './gate';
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

/** A burn the gate approved and for which the person's consent was checked. */
export type ConsentedBurn = Brand<{ readonly approval: GateApproved }, 'ConsentedBurn'>;

const stamped = new WeakSet<object>();

/** Whether this very value was made here; anything else handed to a builder is not a burn at all. */
export const madeByConsent = (burn: ConsentedBurn): boolean => stamped.has(burn);

/** Made here, and its approval not yet stale at `nowMs`: a copy, or one read back from storage, is not. */
export const usableConsent = (burn: ConsentedBurn, nowMs: number): boolean => stamped.has(burn) && usableApproval(burn.approval, nowMs);

/**
 * Stamps the approvals whose token was typed as asked; the others are named in `refused`. `ticked` is every token the person chose
 * (two that end alike need more characters), `held` every token of the wallet with the symbol CoinGecko gives it.
 */
export function grantConsent(input: {
  readonly approvals: readonly GateApproved[];
  readonly ticked: readonly Mint[];
  readonly held: readonly { readonly mint: Mint; readonly symbol: UntrustedText | null }[];
  readonly typed: ReadonlyMap<Mint, string>;
}): { readonly burns: readonly ConsentedBurn[]; readonly refused: readonly Mint[] } {
  const asked = new Map(input.approvals.map((a) => [a.mint, { mint: a.mint, symbol: a.ask.symbol, typed: a.ask.typed }]));
  const others = input.ticked.filter((mint) => !asked.has(mint)).map((mint) => ({ mint, symbol: null, typed: false }));
  const required = requiredTexts([...asked.values(), ...others], input.held);
  const refused = [...asked.keys()].filter((mint) => !typedMatches(required.get(mint) ?? null, input.typed.get(mint)));
  const burns = input.approvals
    .filter((a) => !refused.includes(a.mint))
    .map((approval) => {
      const burn = Object.freeze({ approval }) as ConsentedBurn;
      stamped.add(burn);
      return burn;
    });
  return { burns, refused };
}
