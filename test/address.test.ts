import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { address, decodeBase58, InvalidAddressError, isAddress, isSignature } from '@core/address';
import { EXAMPLE_WALLETS, PROGRAM_IDS, WRAPPED_SOL_MINT } from '@core/constants';

import { loadFixture } from './support/fixtures';

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
// Test-side encoder, only to build inputs of a chosen byte length.
function encode(bytes: Uint8Array): string {
  let value = 0n;
  for (const byte of bytes) value = (value << 8n) | BigInt(byte);
  let out = '';
  while (value > 0n) {
    out = ALPHABET.charAt(Number(value % 58n)) + out;
    value /= 58n;
  }
  return '1'.repeat(bytes.findIndex((b) => b !== 0) === -1 ? bytes.length : bytes.findIndex((b) => b !== 0)) + out;
}

interface AccountsBody {
  result: { value: { pubkey: string; account: { data: { parsed: { info: { mint: string; owner: string } } } } }[] };
}
interface TxBody {
  result: { transaction: { signatures: string[] } };
}

describe('address validator', () => {
  it('accepts every address in the research data: examples, programs and 423 recorded token accounts, mints and owners', () => {
    const recorded = ['accounts-spam-heavy-spl', 'accounts-spam-heavy-token2022', 'accounts-tidy-spl', 'accounts-tidy-token2022'].flatMap((name) =>
      (loadFixture<AccountsBody>('helius', name).response.body?.result.value ?? []).flatMap((a) => [a.pubkey, a.account.data.parsed.info.mint, a.account.data.parsed.info.owner]),
    );
    const known = new Set([...recorded, ...EXAMPLE_WALLETS.map((w) => w.address), ...Object.values(PROGRAM_IDS), WRAPPED_SOL_MINT]);
    expect(known.size).toBeGreaterThan(400);
    for (const value of known) expect(isAddress(value), value).toBe(true);
    expect(PROGRAM_IDS.system).toBe('1'.repeat(32));
  });

  it('rejects wrong characters, wrong lengths, padding and non-strings', () => {
    const good = 'PEwvWiXaDwAN5yDJ18AYn8y892U1KkdqRSwE1UfJzqi';
    const bad = ['', ' ', ` ${good}`, `${good}\n`, good.replace('E', '0'), good.replace('E', 'O'), good.replace('E', 'I'), good.replace('E', 'l'), good.slice(0, -4), `${good}AAAA`, '1'.repeat(31), '1'.repeat(33), 'https://x.example'];
    for (const value of bad) expect(isAddress(value), JSON.stringify(value)).toBe(false);
    expect(decodeBase58(good)?.length).toBe(32);
    expect(() => address('nope')).toThrow(InvalidAddressError);
  });

  it('tells a signature (64 bytes) from an address (32 bytes)', () => {
    const signature = loadFixture<TxBody>('helius', 'transaction-swap').response.body?.result.transaction.signatures[0] ?? '';
    expect(isSignature(signature)).toBe(true);
    expect(isAddress(signature)).toBe(false);
    expect(isSignature(EXAMPLE_WALLETS[0].address)).toBe(false);
  });

  it('property: 32 bytes decode back exactly; 31, 33 and 64 bytes are not addresses', () => {
    fc.assert(
      fc.property(fc.uint8Array({ minLength: 32, maxLength: 32 }), (bytes) => {
        const text = encode(bytes);
        expect(isAddress(text)).toBe(true);
        expect(decodeBase58(text)).toEqual(bytes);
      }),
    );
    fc.assert(fc.property(fc.constantFrom(31, 33, 64), fc.integer({ min: 0, max: 255 }), (length, fill) => !isAddress(encode(new Uint8Array(length).fill(fill || 1)))));
  });
});
