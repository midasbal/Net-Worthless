// A TEST-ONLY signer for the seeded test wallet (planning/R19_DESIGN.md): it loads the keypair file in-process, checks that the key
// is the wallet's own, and signs the message of an unsigned one-signer wire transaction. It never prints, logs or copies the key and
// is not importable from src/. Used only by test/live/ runs that send through the product's own controllers.
import { createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';

import { base58Of32Bytes } from '@core/solana';

const KEY_FILE = '/root/long-tail/tools/seed/.keypairs/test-wallet.json';
const PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
export const TEST_WALLET = 'HFMsAo7e8euZUpPr2bRPYj1GRwictFXoQUzQHVSZqcvX';

/** Signs with the test wallet's key. Every failure is a fixed sentence: nothing of the file is ever quoted. */
export function loadTestWalletSigner(): (unsigned: Uint8Array) => Uint8Array {
  if ((statSync(KEY_FILE).mode & 0o077) !== 0) throw new Error('the keypair file is readable by others');
  let key: ReturnType<typeof createPrivateKey>;
  try {
    const bytes = Buffer.from(JSON.parse(readFileSync(KEY_FILE, 'utf8')) as number[]);
    key = createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, bytes.subarray(0, 32)]), format: 'der', type: 'pkcs8' });
    bytes.fill(0);
  } catch {
    throw new Error('the keypair file could not be loaded');
  }
  const publicKey = createPublicKey(key).export({ format: 'der', type: 'spki' }).subarray(-32);
  if (base58Of32Bytes(Uint8Array.from(publicKey)) !== TEST_WALLET) throw new Error('the keypair file does not belong to the test wallet');
  return (unsigned) => {
    if (unsigned[0] !== 1) throw new Error('a one-signer transaction is expected');
    const signed = Uint8Array.from(unsigned);
    signed.set(sign(null, Buffer.from(unsigned.subarray(65)), key), 1);
    return signed;
  };
}
