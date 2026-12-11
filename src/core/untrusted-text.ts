// Rule X4. Token names, symbols and other text written by a token's issuer or returned by an upstream are hostile.
// `UntrustedText` is the type of such text after sanitising. It is only ever rendered as a plain text node (never
// as HTML, never inside markup or template logic); markup characters are left as they are because escaping is the
// renderer's job, not a property of the data.
import type { Brand } from './brand';
import { IMAGE_HOSTS, TEXT_LIMITS } from './constants';

export type UntrustedText = Brand<string, 'UntrustedText'>;

// Removed outright: control characters (Cc), format characters (Cf: bidi controls and isolates, zero-width characters,
// the soft hyphen, the BOM, tag characters), line and paragraph separators, lone surrogates, and the Unicode
// non-characters. Also the default-ignorable code points that are not format characters (the Hangul fillers, the combining
// grapheme joiner, the Khmer inherent vowels, the variation selectors) and the Braille blank: they draw nothing, so a name made of
// them would look empty while being a name (R6.1, planning/R61_SECURITY.md). Any remaining run of white space becomes one space.
const REMOVED = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}\p{Default_Ignorable_Code_Point}\u2800﷐-﷯￾￿]/gu;
const WHITE_SPACE_RUN = /\s+/gu;

/**
 * Sanitises any value into `UntrustedText`: non-strings become the empty string; unwanted characters are removed;
 * white space is collapsed and trimmed; the length is capped in code points (never splitting a surrogate pair).
 */
export function sanitizeUntrusted(input: unknown, maxCodePoints: number = TEXT_LIMITS.generic): UntrustedText {
  if (typeof input !== 'string') return '' as UntrustedText;
  const cleaned = input.replace(REMOVED, '').replace(WHITE_SPACE_RUN, ' ').trim();
  const points = Array.from(cleaned);
  const capped = points.length > maxCodePoints ? points.slice(0, maxCodePoints).join('').trimEnd() : cleaned;
  return capped as UntrustedText;
}

export const sanitizeTokenName = (input: unknown): UntrustedText => sanitizeUntrusted(input, TEXT_LIMITS.tokenName);
export const sanitizeTokenSymbol = (input: unknown): UntrustedText => sanitizeUntrusted(input, TEXT_LIMITS.tokenSymbol);

/**
 * A token logo URL from an upstream (X4, GAP-4): returned only when it is `https:`, has no credentials or port, and its
 * host is exactly one of the two CoinGecko image hosts; anything else is null and the neutral placeholder is shown.
 */
export function safeImageUrl(input: unknown): string | null {
  if (typeof input !== 'string' || input.length > 2048) return null;
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.port !== '') return null;
  return IMAGE_HOSTS.some((host) => host === url.hostname) ? url.href : null;
}
