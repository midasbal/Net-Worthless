// A transaction as text (roadmap R0.8 follow-up). The relay and the simulation work on the decoded bytes and send the canonical
// base64 of those bytes, never the string the client wrote: a decoder can accept text that differs from the canonical encoding
// (non-zero padding bits, a stray character), and what was checked must be exactly what is sent.
import 'server-only';

import { fromBase64, toBase64 } from '@core/solana';

import { ApiError } from './framework';

export function transactionBytes(text: string): { readonly bytes: Uint8Array; readonly canonical: string } {
  if (text.length === 0 || text.length % 4 !== 0) throw new ApiError('bad_request');
  let bytes: Uint8Array;
  try {
    bytes = fromBase64(text);
  } catch {
    throw new ApiError('bad_request');
  }
  if (bytes.length === 0) throw new ApiError('bad_request');
  return { bytes, canonical: toBase64(bytes) };
}
