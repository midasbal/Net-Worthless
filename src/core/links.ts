// R-N2, candidate 4: the one place a link to another site is made (SPEC 4.2, 4.7). A link is built only from a validated address,
// a validated signature or a coin id of the shape CoinGecko uses, on a fixed host; anything else gives nothing. The render guard
// (`scripts/check/render.mjs`) lets an `href` come from nowhere else, so no field of a token can ever reach one.
import { isMint, isSignature } from './address';
import { ATTRIBUTION, COIN_PAGE_URL, EXPLORER_TX_URL, POOL_PAGE_URL } from './constants';

/** A CoinGecko coin id: lower-case letters, digits and hyphens. */
const COIN_ID = /^[a-z0-9-]{1,100}$/;
export const isCoinId = (text: unknown): text is string => typeof text === 'string' && COIN_ID.test(text);

/** SPEC 5's attribution parameters, taken from its one attribution link, for the pages CoinGecko owns. */
const UTM = new URL(ATTRIBUTION.coingecko.url).search;

export type LinkKind = 'pool' | 'coin' | 'tx';
export interface LinkTarget {
  readonly kind: LinkKind;
  readonly target: string;
}

/**
 * `pool`: a pool address, to GeckoTerminal's page for it. `coin`: a CoinGecko coin id, to its coin page. `tx`: a signature, to
 * Solana's explorer. Null when the target is not what its kind requires, whatever it is and wherever it came from.
 */
export function linkTo(kind: string, target: unknown): string | null {
  if (typeof target !== 'string') return null;
  switch (kind) {
    case 'pool':
      return isMint(target) ? `${POOL_PAGE_URL}${target}${UTM}` : null;
    case 'coin':
      return isCoinId(target) ? `${COIN_PAGE_URL}${target}${UTM}` : null;
    case 'tx':
      return isSignature(target) ? `${EXPLORER_TX_URL}${target}` : null;
    default:
      return null;
  }
}
