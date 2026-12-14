// What a visitor typed into the address field, judged in the browser. Nothing here is sent anywhere. A seed phrase or a private
// key is told apart from a mistyped address so that it can be cleared at once, with a warning.
import { decodeBase58, isAddress, SIGNATURE_BYTES } from '@core/address';
import { CHECK_PATH } from '@core/constants';

export type Verdict = { readonly kind: 'ok'; readonly to: string } | { readonly kind: 'empty' | 'invalid' | 'phrase' | 'secret' };

/** The words of the shortest seed phrase wallets write. */
const PHRASE_WORDS = 12;

export function judgeAddress(typed: string): Verdict {
  const text = typed.trim();
  if (text === '') return { kind: 'empty' };
  // A keypair as a list of numbers, or 64 bytes in base58: the shape of a private key (a signature has it too).
  if (/^\[\s*\d+\s*,/.test(text) || decodeBase58(text)?.length === SIGNATURE_BYTES) return { kind: 'secret' };
  if (text.split(/[\s,]+/).length >= PHRASE_WORDS) return { kind: 'phrase' };
  return isAddress(text) ? { kind: 'ok', to: `${CHECK_PATH}#${text}` } : { kind: 'invalid' };
}
