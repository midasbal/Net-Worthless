// Solana addresses and signatures. A small base58 decoder lives here (no dependency until Kit arrives in R0.6):
// an address is valid when it is base58 and decodes to exactly 32 bytes; a signature when it decodes to exactly 64.
// Shared by the client (input validation, no network call on bad input) and the server (route validation).
import type { Brand } from './brand';

export type Address = Brand<string, 'Address'>;
export type Mint = Brand<string, 'Mint'>;
export type Signature = Brand<string, 'Signature'>;

export const ADDRESS_BYTES = 32;
export const SIGNATURE_BYTES = 64;

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const INDEX = new Map<string, number>([...ALPHABET].map((char, i) => [char, i]));

// A 32-byte value is 32 to 44 characters, a 64-byte value 64 to 88; the bound keeps hostile input from costing work.
const MAX_CHARS = 88;

/** Decodes base58 text, or returns undefined when it has a character outside the alphabet or is too long. */
export function decodeBase58(text: string): Uint8Array | undefined {
  if (typeof text !== 'string' || text.length === 0 || text.length > MAX_CHARS) return undefined;
  // Little-endian base-256 digits, built one base58 digit at a time.
  const bytes: number[] = [];
  for (const char of text) {
    let carry = INDEX.get(char);
    if (carry === undefined) return undefined;
    for (let i = 0; i < bytes.length; i += 1) {
      carry += (bytes[i] ?? 0) * 58;
      bytes[i] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  let leadingZeros = 0;
  while (leadingZeros < text.length && text[leadingZeros] === '1') leadingZeros += 1;
  return Uint8Array.from([...new Array<number>(leadingZeros).fill(0), ...bytes.reverse()]);
}

function decodesTo(text: string, length: number): boolean {
  return decodeBase58(text)?.length === length;
}

export const isAddress = (text: string): text is Address => decodesTo(text, ADDRESS_BYTES);
export const isMint = (text: string): text is Mint => decodesTo(text, ADDRESS_BYTES);
export const isSignature = (text: string): text is Signature => decodesTo(text, SIGNATURE_BYTES);

/** An address as the app shortens it: the first and last four characters. */
export const shortAddress = (value: string): string => `${value.slice(0, 4)}…${value.slice(-4)}`;

export class InvalidAddressError extends Error {
  constructor() {
    super('not a valid Solana address');
    this.name = 'InvalidAddressError';
  }
}

export function address(text: string): Address {
  if (!isAddress(text)) throw new InvalidAddressError();
  return text;
}

export function mint(text: string): Mint {
  if (!isMint(text)) throw new InvalidAddressError();
  return text;
}

export function signature(text: string): Signature {
  if (!isSignature(text)) throw new Error('not a valid Solana signature');
  return text;
}
