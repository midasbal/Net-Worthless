// Rule X4. Token names, symbols and other text written by a token's issuer or returned by an upstream are hostile.
// `UntrustedText` is the type of such text after sanitising. It is only ever rendered as a plain text node (never
// as HTML, never inside markup or template logic); markup characters are left as they are because escaping is the
// renderer's job, not a property of the data.
import type { Brand } from './brand';
import { TEXT_LIMITS } from './constants';

export type UntrustedText = Brand<string, 'UntrustedText'>;

// Removed outright: control characters (Cc), format characters (Cf: bidi controls and isolates, zero-width characters,
// the soft hyphen, the BOM, tag characters), line and paragraph separators, lone surrogates, and the Unicode
// non-characters. Any remaining run of white space becomes one space.
const REMOVED = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}﷐-﷯￾￿]/gu;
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
