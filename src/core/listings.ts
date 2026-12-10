// R-N2: what CoinGecko's list of coins says about a holding's mint (SPEC 4.2). Only positive facts: this mint is a listed coin, or
// another mint is listed under the same symbol and name. No match is no fact, and never reads as "genuine".
import type { UntrustedText } from './untrusted-text';

export type Listing =
  /** This very mint is a coin CoinGecko lists. `id` is CoinGecko's id for it when it has the shape of one. */
  | { readonly kind: 'listed'; readonly name: UntrustedText; readonly id: string | null }
  /** Another mint is listed under this token's symbol and name; its address is shown shortened and never as a link. */
  | { readonly kind: 'other'; readonly name: UntrustedText; readonly id: string | null; readonly mint: string };
