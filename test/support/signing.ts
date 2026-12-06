// Signing for the relay guard tests, without creating a wallet or a keypair: the secret seeds below are the published test
// vectors of RFC 8032 section 7.1 (tests 1 and 2), whose public keys are public knowledge. They hold nothing and never will.
import { createPrivateKey, sign } from 'node:crypto';

import { base58Of32Bytes } from '@core/solana';

const PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
const VECTORS = {
  one: { seed: '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60', publicKey: 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a' },
  two: { seed: '4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb', publicKey: '3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c' },
} as const;

export type Signer = keyof typeof VECTORS;
export const signerAddress = (who: Signer): string => base58Of32Bytes(Uint8Array.from(Buffer.from(VECTORS[who].publicKey, 'hex')));

/** Signs the message of an unsigned one-signer wire transaction (1 count byte, 64 signature bytes, then the message). */
export function signWith(who: Signer, unsigned: Uint8Array): Uint8Array {
  if (unsigned[0] !== 1) throw new Error('a one-signer transaction is expected');
  const key = createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, Buffer.from(VECTORS[who].seed, 'hex')]), format: 'der', type: 'pkcs8' });
  const signed = Uint8Array.from(unsigned);
  signed.set(sign(null, Buffer.from(unsigned.subarray(65)), key), 1);
  return signed;
}
