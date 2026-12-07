// R1.1: token accounts and mints decoded from raw bytes written independently (test/support/token-bytes.ts), the recorded mints of a
// real wallet, and every way the bytes can be wrong. An extension the app does not know is `unknown`, never dropped.
// eslint-disable-next-line no-restricted-imports -- a program-derived address made by the library, to test the check against
import { address as kitAddress, getProgramDerivedAddress } from '@solana/kit';
import { describe, expect, it } from 'vitest';

import { PROGRAM_IDS } from '@core/constants';
import { decodeMintData, decodeTokenAccountData, tokenProgramOf } from '@core/solana';

import { loadFixture } from './support/fixtures';
import { signerAddress } from './support/signing';
import { addressFrom, EXT, f64, mintBytes, TOKEN, TOKEN_2022, tlv, tokenAccountBytes, u16, u64, ZERO_KEY } from './support/token-bytes';

const MINT = addressFrom(1);
const OWNER = addressFrom(2);
const HOOK = addressFrom(3);
const AUTH = addressFrom(4);
const base = { mint: MINT, owner: OWNER, amount: 7n };
const account = (extensions: Uint8Array[], over: Partial<Parameters<typeof tokenAccountBytes>[0]> = {}) => decodeTokenAccountData(tokenAccountBytes({ ...base, ...over, extensions }), 'token-2022');
const accountExt = (extensions: Uint8Array[]) => {
  const r = account(extensions);
  if (!r.ok) throw new Error(`decode failed: ${r.reason}`);
  return r.value.extensions;
};
const mintExt = (extensions: Uint8Array[]) => {
  const r = decodeMintData(mintBytes({ decimals: 6, extensions }), 'token-2022');
  if (!r.ok) throw new Error(`decode failed: ${r.reason}`);
  return r.value.extensions;
};

describe('token accounts: the base layout', () => {
  it('reads every field, with u64 values exact up to the maximum', () => {
    const r = decodeTokenAccountData(tokenAccountBytes({ ...base, amount: 18_446_744_073_709_551_615n, delegate: HOOK, delegatedAmount: 9_007_199_254_740_993n, closeAuthority: AUTH, native: 2_039_280n, state: 'frozen' }), 'token');
    expect(r).toEqual({ ok: true, value: { program: 'token', mint: MINT, owner: OWNER, amount: 18_446_744_073_709_551_615n, delegate: HOOK, state: 'frozen', nativeReserve: 2_039_280n, delegatedAmount: 9_007_199_254_740_993n, closeAuthority: AUTH, extensions: [] } });
  });

  it('reads an account with nothing optional set', () => {
    const r = decodeTokenAccountData(tokenAccountBytes({ ...base, amount: 0n }), 'token');
    expect(r).toMatchObject({ ok: true, value: { amount: 0n, delegate: null, nativeReserve: null, closeAuthority: null, state: 'initialized', extensions: [] } });
  });

  it.each([
    ['too short', new Uint8Array(164), 'token', 'wrong-length'],
    ['empty', new Uint8Array(0), 'token', 'wrong-length'],
    ['an extension on the legacy program', tokenAccountBytes({ ...base, extensions: [EXT.immutableOwner()] }), 'token', 'wrong-length'],
    ['an uninitialized account', tokenAccountBytes({ ...base, state: 'uninitialized' }), 'token', 'not-initialized'],
    ['the wrong account-type byte', tokenAccountBytes({ ...base, extensions: [EXT.immutableOwner()], accountType: 1 }), 'token-2022', 'wrong-account-type'],
    ['an extension that runs past the end', (() => { const b = tokenAccountBytes({ ...base, extensions: [EXT.immutableOwner()] }); return b.subarray(0, b.length - 1); })(), 'token-2022', 'truncated-extension'],
    ['a length field longer than the data', tokenAccountBytes({ ...base, extensions: [Uint8Array.of(7, 0, 200, 0)] }), 'token-2022', 'truncated-extension'],
    ['three bytes after the last entry', tokenAccountBytes({ ...base, extensions: [EXT.immutableOwner(), Uint8Array.of(1, 2, 3)] }), 'token-2022', 'truncated-extension'],
  ] as const)('%s is refused (%s)', (_name, bytes, program, reason) => {
    expect(decodeTokenAccountData(bytes, program)).toEqual({ ok: false, reason });
  });

  it('a Token-2022 account of exactly the base size has no extensions, and zero padding after the entries is the end', () => {
    expect(decodeTokenAccountData(tokenAccountBytes(base), 'token-2022')).toMatchObject({ ok: true, value: { extensions: [] } });
    const padded = tokenAccountBytes({ ...base, extensions: [EXT.immutableOwner(), new Uint8Array(12)] });
    expect(decodeTokenAccountData(padded, 'token-2022')).toMatchObject({ ok: true, value: { extensions: [{ kind: 'immutableOwner' }] } });
  });
});

describe('token accounts: Token-2022 extensions, each', () => {
  it('reads the ones this app interprets', () => {
    expect(accountExt([EXT.transferFeeAmount(12_345n)])).toEqual([{ kind: 'transferFeeAmount', withheldAmount: 12_345n }]);
    expect(accountExt([EXT.transferFeeAmount(18_446_744_073_709_551_615n)])).toEqual([{ kind: 'transferFeeAmount', withheldAmount: 18_446_744_073_709_551_615n }]);
    expect(accountExt([EXT.transferHookAccount(true)])).toEqual([{ kind: 'transferHookAccount', transferring: true }]);
    expect(accountExt([EXT.nonTransferableAccount()])).toEqual([{ kind: 'nonTransferableAccount' }]);
    expect(accountExt([EXT.pausableAccount()])).toEqual([{ kind: 'pausableAccount' }]);
    expect(accountExt([EXT.immutableOwner()])).toEqual([{ kind: 'immutableOwner' }]);
    expect(accountExt([EXT.memoTransfer(true)])).toEqual([{ kind: 'memoTransfer', required: true }]);
    expect(accountExt([EXT.cpiGuard(false)])).toEqual([{ kind: 'cpiGuard', locked: false }]);
    expect(accountExt([EXT.confidentialTransferAccount()])).toEqual([{ kind: 'confidentialTransferAccount', closable: true }]);
    for (const at of [33, 97, 224]) expect(accountExt([EXT.confidentialTransferAccount([at])]), String(at)).toEqual([{ kind: 'confidentialTransferAccount', closable: false }]);
    expect(accountExt([EXT.confidentialTransferAccount([0, 32, 225, 294])])).toEqual([{ kind: 'confidentialTransferAccount', closable: true }]); // the key and the other fields do not count
    expect(accountExt([EXT.confidentialTransferFeeAmount(false), EXT.confidentialTransferFeeAmount(true)].slice(0, 1))).toEqual([{ kind: 'confidentialTransferFeeAmount', closable: true }]);
    expect(accountExt([EXT.confidentialTransferFeeAmount(true)])).toEqual([{ kind: 'confidentialTransferFeeAmount', closable: false }]);
  });

  it('keeps several at once, in order', () => {
    expect(accountExt([EXT.immutableOwner(), EXT.transferFeeAmount(1n), EXT.transferHookAccount(false)]).map((e) => e.kind)).toEqual(['immutableOwner', 'transferFeeAmount', 'transferHookAccount']);
  });

  it('an unknown type id is kept as unknown with its id, and so is every id above the ones the codecs know', () => {
    expect(accountExt([EXT.raw(60, Uint8Array.of(1, 2, 3, 4))])).toEqual([{ kind: 'unknown', typeId: 60 }]);
    expect(accountExt([EXT.raw(29, new Uint8Array(0)), EXT.raw(65_535, new Uint8Array(0))])).toEqual([{ kind: 'unknown', typeId: 29 }, { kind: 'unknown', typeId: 65_535 }]);
  });

  it('a known type whose value does not fit its layout is unknown, not guessed', () => {
    expect(accountExt([EXT.raw(2, Uint8Array.of(1, 2, 3))])).toEqual([{ kind: 'unknown', typeId: 2 }]);
    expect(accountExt([EXT.raw(15, new Uint8Array(0))])).toEqual([{ kind: 'unknown', typeId: 15 }]);
  });

  it('a mint extension on an account, an account extension on a mint, and a repeated extension are unknown', () => {
    expect(accountExt([EXT.raw(1, new Uint8Array(108))])).toEqual([{ kind: 'unknown', typeId: 1 }]);
    expect(mintExt([EXT.raw(2, u64(5n))])).toEqual([{ kind: 'unknown', typeId: 2 }]);
    expect(accountExt([EXT.immutableOwner(), EXT.immutableOwner()])).toEqual([{ kind: 'unknown', typeId: 7 }, { kind: 'unknown', typeId: 7 }]);
  });
});

describe('mints: the base layout and every tracked extension', () => {
  it('reads decimals, supply and both authorities; a mint without a freeze authority has none', () => {
    expect(decodeMintData(mintBytes({ decimals: 9, supply: 18_446_744_073_709_551_615n, mintAuthority: AUTH, freezeAuthority: HOOK }), 'token')).toEqual({ ok: true, value: { program: 'token', mintAuthority: AUTH, mintByProgram: expect.any(Boolean), supply: 18_446_744_073_709_551_615n, decimals: 9, freezeAuthority: HOOK, extensions: [] } });
    expect(decodeMintData(mintBytes({ decimals: 0 }), 'token')).toMatchObject({ ok: true, value: { mintAuthority: null, freezeAuthority: null, decimals: 0 } });
  });

  it('says whether a program can mint: off the curve yes, a keypair\u2019s public key or a revoked authority no', async () => {
    // On the curve: the public keys of the RFC 8032 test vectors. Off it: Raydium AMM v4's authority (checked on chain, R4.1)
    // and an address derived here from a program.
    const [derived] = await getProgramDerivedAddress({ programAddress: kitAddress(PROGRAM_IDS.token), seeds: ['net worthless test'] });
    const byProgram = (mintAuthority?: string) => {
      const decoded = decodeMintData(mintBytes({ decimals: 6, ...(mintAuthority ? { mintAuthority } : {}) }), 'token');
      return decoded.ok && decoded.value.mintByProgram;
    };
    expect([signerAddress('one'), signerAddress('two'), undefined].map(byProgram)).toEqual([false, false, false]);
    expect(['5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1', derived].map(byProgram)).toEqual([true, true]);
  });

  it.each([
    ['too short', new Uint8Array(81), 'token', 'wrong-length'],
    ['an extension on the legacy program', mintBytes({ decimals: 6, extensions: [EXT.nonTransferable()] }), 'token', 'wrong-length'],
    ['an uninitialized mint', mintBytes({ decimals: 6, initialized: false }), 'token', 'not-initialized'],
    ['the wrong account-type byte (a token account type)', mintBytes({ decimals: 6, extensions: [EXT.nonTransferable()], accountType: 2 }), 'token-2022', 'wrong-account-type'],
    ['an entry cut short', (() => { const b = mintBytes({ decimals: 6, extensions: [EXT.transferHook(HOOK)] }); return b.subarray(0, b.length - 5); })(), 'token-2022', 'truncated-extension'],
  ] as const)('%s is refused (%s)', (_name, bytes, program, reason) => {
    expect(decodeMintData(bytes, program)).toEqual({ ok: false, reason });
  });

  it('transfer fee config: the authority, the withheld amount and both fee schedules', () => {
    expect(mintExt([EXT.transferFeeConfig({ withdraw: AUTH, withheld: 99n, older: [1n, 500n, 25], newer: [7n, 18_446_744_073_709_551_615n, 10_000] })])).toEqual([
      { kind: 'transferFeeConfig', withdrawWithheldAuthority: AUTH, withheldAmount: 99n, older: { epoch: 1n, maximumFee: 500n, basisPoints: 25 }, newer: { epoch: 7n, maximumFee: 18_446_744_073_709_551_615n, basisPoints: 10_000 } },
    ]);
  });

  it('transfer hook: the program id (GAP-5), and an all-zero key is "none"', () => {
    expect(mintExt([EXT.transferHook(HOOK, AUTH)])).toEqual([{ kind: 'transferHook', authority: AUTH, programId: HOOK }]);
    expect(mintExt([EXT.transferHook(null)])).toEqual([{ kind: 'transferHook', authority: null, programId: null }]);
  });

  it('pausable, non-transferable, mint close authority', () => {
    expect(mintExt([EXT.pausableConfig(true, AUTH)])).toEqual([{ kind: 'pausable', authority: AUTH, paused: true }]);
    expect(mintExt([EXT.pausableConfig(false)])).toEqual([{ kind: 'pausable', authority: null, paused: false }]);
    expect(mintExt([EXT.nonTransferable()])).toEqual([{ kind: 'nonTransferable' }]);
    expect(mintExt([EXT.mintCloseAuthority(AUTH)])).toEqual([{ kind: 'mintCloseAuthority', authority: AUTH }]);
  });

  it('interest-bearing: rates are signed and the timestamps exact', () => {
    expect(mintExt([EXT.interestBearing({ authority: AUTH, init: 1_700_000_000n, pre: -250, last: 1_750_000_000n, current: 32_767 })])).toEqual([
      { kind: 'interestBearing', rateAuthority: AUTH, initializationTimestamp: 1_700_000_000n, preUpdateAverageRate: -250, lastUpdateTimestamp: 1_750_000_000n, currentRate: 32_767 },
    ]);
  });

  it('scaled UI amount: the multipliers are the exact decimal value of the stored double (no float rounding)', () => {
    const [ext] = mintExt([EXT.scaledUiAmount({ multiplier: 1.5, effective: 1_800_000_000n, next: 0.1, authority: AUTH })]);
    expect(ext).toMatchObject({ kind: 'scaledUiAmount', authority: AUTH, newMultiplierEffectiveTimestamp: 1_800_000_000n });
    if (ext?.kind !== 'scaledUiAmount') throw new Error('kind');
    expect(ext.multiplier.toFixed()).toBe('1.5');
    expect(ext.newMultiplier.toFixed()).toBe('0.1000000000000000055511151231257827021181583404541015625');
  });

  it('a multiplier that is NaN or infinite makes the extension unknown', () => {
    const nan = tlv(25, new Uint8Array([...ZERO_KEY, ...f64(Number.NaN), ...u64(0n), ...f64(1)]));
    expect(mintExt([nan])).toEqual([{ kind: 'unknown', typeId: 25 }]);
  });

  it('extensions that are known and not interpreted are named, not dropped', () => {
    expect(mintExt([EXT.metadataPointer(), EXT.raw(6, Uint8Array.of(2))])).toEqual([
      { kind: 'other', name: 'metadataPointer' },
      { kind: 'other', name: 'defaultAccountState' },
    ]);
  });

  it('permanent delegate, permissioned burn and confidential mint/burn, with an all-zero key meaning nobody', () => {
    expect(mintExt([EXT.permanentDelegate(addressFrom(3)), EXT.permissionedBurn(addressFrom(4)), EXT.confidentialMintBurn()])).toEqual([
      { kind: 'permanentDelegate', delegate: addressFrom(3) },
      { kind: 'permissionedBurn', authority: addressFrom(4) },
      { kind: 'confidentialMintBurn' },
    ]);
    expect(mintExt([EXT.permanentDelegate(null), EXT.permissionedBurn(null)])).toEqual([{ kind: 'permanentDelegate', delegate: null }, { kind: 'permissionedBurn', authority: null }]);
  });

  it('a mint extension with a type id beyond the codecs is unknown', () => {
    expect(mintExt([EXT.nonTransferable(), EXT.raw(77, new Uint8Array(4))])).toEqual([{ kind: 'nonTransferable' }, { kind: 'unknown', typeId: 77 }]);
  });
});

describe('the recorded mints of a real wallet', () => {
  it('every mint of the Token-2022 wallet decodes, and the stock-token mint shows scaled UI amount, pausable and a transfer hook', () => {
    const body = JSON.parse(String(loadFixture('helius', 'mints-t22-1').response.bodyText)) as { result: { value: ({ owner: string; data: [string, string] } | null)[] } };
    const decoded = body.result.value.slice(1).map((m) => {
      if (m === null) throw new Error('a mint is missing');
      const program = tokenProgramOf(m.owner);
      if (program === null) throw new Error('not a token program');
      const r = decodeMintData(Uint8Array.from(Buffer.from(m.data[0], 'base64')), program);
      if (!r.ok) throw new Error(`mint failed: ${r.reason}`);
      return r.value;
    });
    expect(decoded.length).toBeGreaterThan(0);
    const kinds = new Set(decoded.flatMap((m) => m.extensions.map((e) => e.kind)));
    expect(kinds.has('unknown')).toBe(false);
    expect(['scaledUiAmount', 'pausable', 'transferHook'].filter((k) => kinds.has(k as never))).toEqual(['scaledUiAmount', 'pausable', 'transferHook']);
    expect(u16(1)).toEqual(Uint8Array.of(1, 0));
    expect(TOKEN).not.toBe(TOKEN_2022);
  });
});
