// Key material, recognised without reading any key from the environment: Base58 and hex decoding, and the Ed25519 test that tells
// a Solana keypair (64 bytes: a 32-byte seed, then the public key derived from it) from a transaction signature of the same
// length (roadmap R0.9, THREAT_MODEL GAP-19).
import { createPrivateKey, createPublicKey } from 'node:crypto';

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

export function decodeBase58(text) {
  let value = 0n;
  for (const char of text) {
    const digit = ALPHABET.indexOf(char);
    if (digit === -1) return null;
    value = value * 58n + BigInt(digit);
  }
  const bytes = [];
  while (value > 0n) {
    bytes.unshift(Number(value & 0xffn));
    value >>= 8n;
  }
  for (const char of text) {
    if (char !== '1') break;
    bytes.unshift(0);
  }
  return Uint8Array.from(bytes);
}

const PKCS8_ED25519 = Buffer.from('302e020100300506032b657004220420', 'hex');

/** The Ed25519 public key of a 32-byte seed. */
export function publicKeyOf(seed) {
  const key = createPrivateKey({ key: Buffer.concat([PKCS8_ED25519, Buffer.from(seed)]), format: 'der', type: 'pkcs8' });
  return Uint8Array.from(createPublicKey(key).export({ type: 'spki', format: 'der' }).subarray(-32));
}

/** True when 64 bytes are a keypair: the last 32 are the public key of the first 32. */
export function isKeypair(bytes) {
  if (bytes.length !== 64) return false;
  const derived = publicKeyOf(bytes.subarray(0, 32));
  return derived.every((b, i) => b === bytes[32 + i]);
}
