// R1.1: the pure classifier, state by state, from raw bytes written independently. Whatever cannot be known is an explicit state
// with a plain reason; nothing is guessed.
import { describe, expect, it } from 'vitest';

import { PROGRAM_IDS } from '@core/constants';
import type { TokenProgramKind } from '@core/domain';
import { buildWalletReading, classifyTokenAccount, type MintRead, type RawChainAccount } from '@core/wallet-reading';
import { decodeMintData } from '@core/solana';

import { addressFrom, EXT, mintBytes, TOKEN, TOKEN_2022, tokenAccountBytes } from './support/token-bytes';

const WALLET = addressFrom(10);
const MINT = addressFrom(11);
const OTHER = addressFrom(12);
const AUTH = addressFrom(13);
const NOW = 1_800_000_000_000;

const chain = (data: Uint8Array, over: Partial<RawChainAccount> & { program?: string } = {}): RawChainAccount => ({ owner: over.program ?? TOKEN, lamports: 2_039_280n, data, ...('lamports' in over ? { lamports: over.lamports as bigint | null } : {}) });
const mintOf = (program: TokenProgramKind, spec: Parameters<typeof mintBytes>[0]): MintRead => {
  const r = decodeMintData(mintBytes(spec), program);
  return r.ok ? { ok: true, mint: r.value } : { ok: false, reason: r.reason };
};
const classify = (spec: Parameters<typeof tokenAccountBytes>[0], mint: MintRead, program: TokenProgramKind = 'token', over: { lamports?: bigint | null; chainProgram?: string; wallet?: string } = {}) =>
  classifyTokenAccount({
    pubkey: addressFrom(99),
    program,
    chain: chain(tokenAccountBytes(spec), { program: over.chainProgram ?? (program === 'token' ? TOKEN : TOKEN_2022), ...('lamports' in over ? { lamports: over.lamports ?? null } : {}) }),
    wallet: over.wallet ?? WALLET,
    mintRead: () => mint,
    nowMs: NOW,
  });
const plain6 = mintOf('token', { decimals: 6, freezeAuthority: AUTH });
const base = { mint: MINT, owner: WALLET };
const kind = (a: ReturnType<typeof classify>) => a.condition.kind;

describe('empty accounts', () => {
  it('an empty account is closable, and carries its own lamports (older accounts hold more)', () => {
    const a = classify({ ...base, amount: 0n }, plain6, 'token', { lamports: 2_039_280n });
    expect(a.condition).toEqual({ kind: 'closable-empty' });
    expect(a.lamports).toBe(2_039_280n);
    expect(a.amount).toBe(0n);
    expect(a.decimals).toBe(6);
    expect(a.explanation).toMatch(/returns its rent/);
    expect(classify({ ...base, amount: 0n }, plain6, 'token', { lamports: 2_500_000n }).lamports).toBe(2_500_000n);
  });

  it('an empty frozen account is closable too (a freeze does not block CloseAccount)', () => {
    expect(classify({ ...base, amount: 0n, state: 'frozen' }, plain6).condition).toEqual({ kind: 'frozen-empty' });
    expect(classify({ ...base, amount: 0n, state: 'frozen' }, plain6).frozen).toBe(true);
  });

  it('an empty account with withheld transfer fees is blocked, and says why', () => {
    const mint = mintOf('token-2022', { decimals: 6, extensions: [EXT.transferFeeConfig()] });
    const a = classify({ ...base, amount: 0n, extensions: [EXT.transferFeeAmount(500n)] }, mint, 'token-2022');
    expect(a.condition).toEqual({ kind: 'empty-blocked', reasons: ['withheld-fees'] });
    expect(a.explanation).toMatch(/transfer fees/);
    expect(classify({ ...base, amount: 0n, extensions: [EXT.transferFeeAmount(0n)] }, mint, 'token-2022').condition).toEqual({ kind: 'closable-empty' });
  });

  it('frozen and withheld: blocked (the withheld fees are the blocker), frozen still recorded', () => {
    const mint = mintOf('token-2022', { decimals: 6, extensions: [EXT.transferFeeConfig()] });
    const a = classify({ ...base, amount: 0n, state: 'frozen', extensions: [EXT.transferFeeAmount(1n)] }, mint, 'token-2022');
    expect(a.condition).toEqual({ kind: 'empty-blocked', reasons: ['withheld-fees'] });
    expect(a.frozen).toBe(true);
  });

  it('a close authority other than the owner blocks; the owner as its own close authority does not', () => {
    const foreign = classify({ ...base, amount: 0n, closeAuthority: AUTH }, plain6);
    expect(foreign.condition).toEqual({ kind: 'empty-blocked', reasons: ['foreign-close-authority'] });
    expect(foreign.closeAuthority).toBe(AUTH);
    expect(classify({ ...base, amount: 0n, closeAuthority: WALLET }, plain6).condition).toEqual({ kind: 'closable-empty' });
  });

  it('reasons add up: withheld fees and a foreign close authority', () => {
    const mint = mintOf('token-2022', { decimals: 6, extensions: [EXT.transferFeeConfig()] });
    expect(classify({ ...base, amount: 0n, closeAuthority: AUTH, extensions: [EXT.transferFeeAmount(1n)] }, mint, 'token-2022').condition).toEqual({ kind: 'empty-blocked', reasons: ['withheld-fees', 'foreign-close-authority'] });
  });

  it("a confidential balance or fee blocks the close exactly when the program's own test would", () => {
    const mint = mintOf('token-2022', { decimals: 6, extensions: [EXT.metadataPointer()] });
    const of = (extension: Uint8Array) => classify({ ...base, amount: 0n, extensions: [extension] }, mint, 'token-2022').condition;
    expect(of(EXT.confidentialTransferAccount())).toEqual({ kind: 'closable-empty' });
    expect(of(EXT.confidentialTransferAccount([161]))).toEqual({ kind: 'empty-blocked', reasons: ['confidential-balance'] });
    expect(of(EXT.confidentialTransferFeeAmount(false))).toEqual({ kind: 'closable-empty' });
    expect(of(EXT.confidentialTransferFeeAmount(true))).toEqual({ kind: 'empty-blocked', reasons: ['confidential-balance'] });
  });

  it('an empty wrapped-SOL account closes and returns all its lamports; a delegate does not matter when empty', () => {
    const a = classify({ mint: 'So11111111111111111111111111111111111111112', owner: WALLET, amount: 0n, native: 2_039_280n, delegate: AUTH }, mintOf('token', { decimals: 9 }));
    expect(a.condition).toEqual({ kind: 'closable-empty' });
    expect(a.isNative).toBe(true);
    expect(a.delegate).toBe(AUTH);
    expect(a.explanation).toMatch(/wrapped-SOL/);
  });
});

describe('accounts with a balance', () => {
  it('a holding', () => {
    const a = classify({ ...base, amount: 5_000_000n }, plain6);
    expect(a.condition).toEqual({ kind: 'holding' });
    expect(a.display).toMatchObject({ basis: 'raw', derived: false });
    expect(a.display?.value.toFixed()).toBe('5');
  });

  it('a frozen holding, and the holding with a delegate keeps the delegate and its amount', () => {
    expect(classify({ ...base, amount: 5n, state: 'frozen' }, plain6).condition).toEqual({ kind: 'frozen-holding' });
    const delegated = classify({ ...base, amount: 5n, delegate: AUTH, delegatedAmount: 3n }, plain6);
    expect(delegated.condition).toEqual({ kind: 'holding' });
    expect([delegated.delegate, delegated.delegatedAmount]).toEqual([AUTH, 3n]);
  });

  it('non-transferable, by the mint extension or by the account extension', () => {
    const mint = mintOf('token-2022', { decimals: 0, extensions: [EXT.nonTransferable()] });
    expect(classify({ ...base, amount: 1n, extensions: [EXT.nonTransferableAccount(), EXT.immutableOwner()] }, mint, 'token-2022').condition).toEqual({ kind: 'non-transferable' });
    expect(classify({ ...base, amount: 1n }, mint, 'token-2022').condition).toEqual({ kind: 'non-transferable' });
    expect(classify({ ...base, amount: 1n, extensions: [EXT.nonTransferableAccount()] }, mintOf('token-2022', { decimals: 0, extensions: [EXT.metadataPointer()] }), 'token-2022').condition).toEqual({ kind: 'non-transferable' });
    expect(classify({ ...base, amount: 1n, state: 'frozen', extensions: [EXT.nonTransferableAccount()] }, mint, 'token-2022').condition).toEqual({ kind: 'frozen-holding' });
  });

  it('a holding that carries withheld fees is still a holding (the fees only matter when it is emptied)', () => {
    const mint = mintOf('token-2022', { decimals: 6, extensions: [EXT.transferFeeConfig()] });
    const a = classify({ ...base, amount: 9n, extensions: [EXT.transferFeeAmount(4n)] }, mint, 'token-2022');
    expect(a.condition).toEqual({ kind: 'holding' });
    expect(a.accountExtensions).toEqual([{ kind: 'transferFeeAmount', withheldAmount: 4n }]);
    expect(a.mintExtensions[0]?.kind).toBe('transferFeeConfig');
  });

  it('a transfer hook: the program id travels with the account (GAP-5)', () => {
    const mint = mintOf('token-2022', { decimals: 6, extensions: [EXT.transferHook(AUTH)] });
    const a = classify({ ...base, amount: 9n, extensions: [EXT.transferHookAccount(false)] }, mint, 'token-2022');
    expect(a.condition.kind).toBe('holding');
    expect(a.mintExtensions).toEqual([{ kind: 'transferHook', authority: null, programId: AUTH }]);
  });

  it('interest-bearing and scaled-UI mints get a derived display amount; the raw amount is untouched', () => {
    const scaled = mintOf('token-2022', { decimals: 6, extensions: [EXT.scaledUiAmount({ multiplier: 2, effective: 0n, next: 2 })] });
    const a = classify({ ...base, amount: 1_500_000n }, scaled, 'token-2022');
    expect(a.amount).toBe(1_500_000n);
    expect(a.display).toMatchObject({ basis: 'scaled-ui-amount', derived: true, at: NOW });
    expect(a.display?.value.toFixed()).toBe('3');
    const interest = mintOf('token-2022', { decimals: 6, extensions: [EXT.interestBearing({ init: 0n, pre: 0, last: 0n, current: 0 })] });
    expect(classify({ ...base, amount: 1_500_000n }, interest, 'token-2022').display?.value.toFixed()).toBe('1.5');
  });
});

describe('extensions that change what an account is', () => {
  const t22 = (extensions: Uint8Array[]) => mintOf('token-2022', { decimals: 6, extensions });
  const held = (mint: MintRead, extensions: Uint8Array[] = [], amount = 5n) => classify({ ...base, amount, extensions }, mint, 'token-2022');

  it('CPI Guard and permanent delegate are flags and leave the condition alone', () => {
    const guarded = held(t22([EXT.metadataPointer()]), [EXT.cpiGuard(true)]);
    expect([guarded.condition.kind, guarded.flags.map((f) => f.kind)]).toEqual(['holding', ['cpi-guard']]);
    expect(held(t22([EXT.metadataPointer()]), [EXT.cpiGuard(false)]).flags).toEqual([]);
    const delegated = held(t22([EXT.permanentDelegate(AUTH)]));
    expect(delegated.condition.kind).toBe('holding');
    expect(delegated.flags).toEqual([{ kind: 'permanent-delegate', delegate: AUTH, reason: "The issuer can move or burn anyone's tokens of this mint at any time." }]);
    expect(held(t22([EXT.permanentDelegate(null)])).flags).toEqual([]);
  });

  it('a paused mint: holdings are paused-holding (also a non-transferable one), empty accounts still close', () => {
    const paused = t22([EXT.pausableConfig(true, AUTH)]);
    const a = held(paused, [EXT.pausableAccount()]);
    expect(a.condition).toEqual({ kind: 'paused-holding' });
    expect(a.explanation).toMatch(/nothing can be moved or burned until the issuer unpauses/);
    expect(held(paused, [EXT.pausableAccount()], 0n).condition).toEqual({ kind: 'closable-empty' });
    expect(held(t22([EXT.pausableConfig(true), EXT.nonTransferable()])).condition).toEqual({ kind: 'paused-holding' });
    expect(classify({ ...base, amount: 5n, state: 'frozen' }, paused, 'token-2022').condition).toEqual({ kind: 'frozen-holding' });
    expect(held(t22([EXT.pausableConfig(false, AUTH)])).condition).toEqual({ kind: 'holding' });
  });
});

describe('an account whose mint was closed', () => {
  const gone: MintRead = { ok: false, reason: 'missing' };
  const reason = 'Its token no longer exists; closing the account returns its rent.';

  it('an empty Token-2022 account is closable, with no decimals and no shown amount', () => {
    const a = classify({ ...base, amount: 0n }, gone, 'token-2022');
    expect([a.condition.kind, a.explanation, a.decimals, a.display, a.mint]).toEqual(['closable-empty', reason, null, null, MINT]);
    expect(classify({ ...base, amount: 0n, state: 'frozen' }, gone, 'token-2022').explanation).toBe(reason);
  });

  it("the account's own extensions and close authority still apply", () => {
    const of = (spec: Partial<Parameters<typeof tokenAccountBytes>[0]>) => classify({ ...base, amount: 0n, ...spec }, gone, 'token-2022').condition;
    expect(of({ extensions: [EXT.transferFeeAmount(1n)] })).toEqual({ kind: 'empty-blocked', reasons: ['withheld-fees'] });
    expect(of({ extensions: [EXT.confidentialTransferAccount([161])] })).toEqual({ kind: 'empty-blocked', reasons: ['confidential-balance'] });
    expect(of({ closeAuthority: AUTH })).toEqual({ kind: 'empty-blocked', reasons: ['foreign-close-authority'] });
    expect(of({ extensions: [EXT.raw(60, new Uint8Array(4))] }).kind).toBe('unknown-extension');
  });

  it('a holding, a classic Token account and a wrapped-SOL account stay unreadable (a classic mint cannot be closed)', () => {
    const missing = { kind: 'unreadable', reason: 'mint-missing' };
    expect(classify({ ...base, amount: 1n }, gone, 'token-2022').condition).toEqual(missing);
    expect(classify({ ...base, amount: 0n }, gone, 'token').condition).toEqual(missing);
    expect(classify({ ...base, amount: 0n, native: 1n }, gone, 'token-2022').condition).toEqual(missing);
  });

  it("SOL sent to the closed mint's address does not hide it", () => {
    const mints = new Map<string, RawChainAccount | null>([[MINT, { owner: PROGRAM_IDS.system, lamports: 890_880n, data: new Uint8Array(0) }]]);
    const r = buildWalletReading({ owner: WALLET, ownerAccount: null, tokenAccounts: [{ program: 'token-2022', pubkey: addressFrom(201), chain: chain(tokenAccountBytes({ ...base, amount: 0n }), { program: TOKEN_2022 }) }], mints, pages: [], nowMs: NOW });
    expect(r.accounts[0]?.explanation).toBe(reason);
  });
});

describe('what cannot be known is a state, with its reason', () => {
  it('an unknown extension on the mint, on the account, or on both', () => {
    const unknownMint = mintOf('token-2022', { decimals: 6, extensions: [EXT.raw(60, new Uint8Array(4))] });
    expect(classify({ ...base, amount: 1n }, unknownMint, 'token-2022').condition).toEqual({ kind: 'unknown-extension', where: 'mint', typeIds: [60] });
    const known = mintOf('token-2022', { decimals: 6, extensions: [EXT.metadataPointer()] });
    expect(classify({ ...base, amount: 0n, extensions: [EXT.raw(61, new Uint8Array(2))] }, known, 'token-2022').condition).toEqual({ kind: 'unknown-extension', where: 'account', typeIds: [61] });
    expect(classify({ ...base, amount: 0n, extensions: [EXT.raw(61, new Uint8Array(2))] }, unknownMint, 'token-2022').condition).toEqual({ kind: 'unknown-extension', where: 'both', typeIds: [61, 60] });
    expect(classify({ ...base, amount: 1n }, unknownMint, 'token-2022').explanation).toMatch(/does not know/);
  });

  it('an unknown extension outranks an empty, frozen or non-transferable account: it is never offered', () => {
    const unknownMint = mintOf('token-2022', { decimals: 6, extensions: [EXT.nonTransferable(), EXT.raw(99, new Uint8Array(0))] });
    expect(kind(classify({ ...base, amount: 0n, state: 'frozen' }, unknownMint, 'token-2022'))).toBe('unknown-extension');
  });

  it.each([
    ['an account that is not a token account', { data: new Uint8Array(100) }, 'malformed-account'],
    ['an account owned by another program', { chainProgram: addressFrom(50) }, 'wrong-program'],
    ['an account owned by the other token program', { chainProgram: TOKEN_2022 }, 'wrong-program'],
    ['an account of another wallet', { wallet: addressFrom(51) }, 'wrong-owner'],
    ['an account whose lamports could not be read exactly', { lamports: null }, 'inexact-number'],
  ] as const)('%s is unreadable (%s)', (_name, over, reason) => {
    const data = 'data' in over ? over.data : tokenAccountBytes({ ...base, amount: 3n });
    const a = classifyTokenAccount({ pubkey: addressFrom(99), program: 'token', chain: { owner: 'chainProgram' in over ? over.chainProgram : TOKEN, lamports: 'lamports' in over ? over.lamports : 2_039_280n, data }, wallet: 'wallet' in over ? over.wallet : WALLET, mintRead: () => plain6, nowMs: NOW });
    expect(a.condition).toEqual({ kind: 'unreadable', reason });
    expect(a.amount).toBeNull();
    expect(a.explanation.length).toBeGreaterThan(20);
  });

  it.each([
    ['a mint that was not found', { ok: false, reason: 'missing' }, 'mint-missing'],
    ['a mint that is not a token program account', { ok: false, reason: 'not-a-token-program' }, 'mint-program-mismatch'],
    ['a mint that does not decode', { ok: false, reason: 'truncated-extension' }, 'malformed-mint'],
    ['a mint of the other token program', mintOf('token-2022', { decimals: 6 }), 'mint-program-mismatch'],
  ] as const)('%s makes the account unreadable (%s)', (_name, mint, reason) => {
    expect(classify({ ...base, amount: 0n }, mint as MintRead).condition).toEqual({ kind: 'unreadable', reason });
  });

  it('amounts are exact to the u64 maximum, and an account with the maximum is a holding', () => {
    const a = classify({ ...base, amount: 18_446_744_073_709_551_615n }, mintOf('token', { decimals: 0 }));
    expect(a.amount).toBe(18_446_744_073_709_551_615n);
    expect(a.condition.kind).toBe('holding');
    expect(a.display?.value.toFixed()).toBe('18446744073709551615');
  });
});

describe('the whole wallet', () => {
  const entry = (n: number, spec: Parameters<typeof tokenAccountBytes>[0], program: TokenProgramKind = 'token') => ({ program, pubkey: addressFrom(200 + n), chain: chain(tokenAccountBytes(spec), { program: program === 'token' ? TOKEN : TOKEN_2022 }) });
  const mints = new Map<string, RawChainAccount | null>([
    [MINT, { owner: TOKEN, lamports: 1n, data: mintBytes({ decimals: 6 }) }],
    [OTHER, { owner: TOKEN_2022, lamports: 1n, data: mintBytes({ decimals: 6, extensions: [EXT.transferFeeConfig(), EXT.pausableConfig(false)] }) }],
  ]);
  const input = (over: Partial<Parameters<typeof buildWalletReading>[0]> = {}): Parameters<typeof buildWalletReading>[0] => ({
    owner: WALLET,
    ownerAccount: { owner: PROGRAM_IDS.system, lamports: 129_456_775n, data: new Uint8Array(0) },
    tokenAccounts: [entry(1, { mint: MINT, owner: WALLET, amount: 0n }), entry(2, { mint: MINT, owner: WALLET, amount: 5n }), entry(3, { mint: OTHER, owner: WALLET, amount: 0n, state: 'frozen', extensions: [EXT.transferFeeAmount(2n)] }, 'token-2022')],
    mints,
    pages: [
      { program: 'token', pages: 1, slots: [10], outOfOrder: false, truncated: false },
      { program: 'token-2022', pages: 1, slots: [10], outOfOrder: false, truncated: false },
    ],
    nowMs: NOW,
    ...over,
  });

  it('counts by program and by condition, zero balances, frozen, withheld fees, close authorities', () => {
    const r = buildWalletReading(input());
    expect(r.counts).toEqual({
      total: 3,
      byProgram: { token: 2, 'token-2022': 1 },
      byCondition: { 'closable-empty': 1, 'frozen-empty': 0, 'empty-blocked': 1, holding: 1, 'frozen-holding': 0, 'paused-holding': 0, 'non-transferable': 0, 'unknown-extension': 0, unreadable: 0 },
      zeroBalance: 2,
      frozen: 1,
      withheldFees: 1,
      closeAuthorities: 0,
      nativeSol: 0,
    });
    expect(r.solLamports).toBe(129_456_775n);
    expect(r.ownerKind).toBe('wallet');
    expect(r.consistent).toBe(true);
    expect(r.notices).toEqual([]);
    expect(r.readAt).toBe(NOW);
  });

  it('a wallet owned by a program is read-only with a plain notice; an unfunded address has zero SOL', () => {
    const program = buildWalletReading(input({ ownerAccount: { owner: addressFrom(70), lamports: 5n, data: new Uint8Array(40) } }));
    expect(program.ownerKind).toBe('program-owned');
    expect(program.notices[0]).toMatch(/owned by a program/);
    const unfunded = buildWalletReading(input({ ownerAccount: null }));
    expect([unfunded.ownerKind, unfunded.solLamports]).toEqual(['unfunded', 0n]);
  });

  it('a SOL balance that is not exact is unknown, with a notice', () => {
    const r = buildWalletReading(input({ ownerAccount: { owner: PROGRAM_IDS.system, lamports: null, data: new Uint8Array(0) } }));
    expect(r.solLamports).toBeNull();
    expect(r.notices.join(' ')).toMatch(/SOL balance is too large/);
  });

  it('a truncated read says so, per program, in plain words', () => {
    const r = buildWalletReading(input({ pages: [{ program: 'token', pages: 10, slots: [10, 10], outOfOrder: false, truncated: true }, { program: 'token-2022', pages: 1, slots: [10], outOfOrder: false, truncated: false }] }));
    expect(r.notices).toEqual([expect.stringMatching(/more than the maximum Token accounts.*first ones.*neither shown nor counted/)]);
  });

  it('the notice follows the page order, not the slots; a pubkey seen twice is kept once and counted', () => {
    const e = entry(1, { mint: MINT, owner: WALLET, amount: 5n });
    const r = buildWalletReading(input({ tokenAccounts: [e, e, entry(2, { mint: MINT, owner: WALLET, amount: 0n })], pages: [{ program: 'token', pages: 2, slots: [10, 12], outOfOrder: true, truncated: false }] }));
    expect([r.consistent, r.duplicates, r.counts.total]).toEqual([false, 1, 2]);
    expect(r.notices).toEqual(['The wallet changed while it was being read; read it again to be sure.']);
    expect(buildWalletReading(input({ pages: [{ program: 'token', pages: 2, slots: [10, 12], outOfOrder: false, truncated: false }] })).notices).toEqual([]);
  });

  it('a mint that was never returned makes only its accounts unreadable; accounts with a missing mint count under unreadable, and inexact lamports get a notice', () => {
    const gone = new Map(mints);
    gone.set(MINT, null);
    const r = buildWalletReading(input({ mints: gone, tokenAccounts: [entry(1, { mint: MINT, owner: WALLET, amount: 0n }), { ...entry(2, { mint: OTHER, owner: WALLET, amount: 0n }, 'token-2022') }, { program: 'token', pubkey: addressFrom(250), chain: { owner: TOKEN, lamports: null, data: tokenAccountBytes({ mint: OTHER, owner: WALLET, amount: 1n }) } }] }));
    expect(r.counts.byCondition.unreadable).toBe(2);
    expect(r.accounts[0]?.condition).toEqual({ kind: 'unreadable', reason: 'mint-missing' });
    expect(r.accounts[1]?.condition.kind).toBe('closable-empty');
    expect(r.notices.join(' ')).toMatch(/1 account holds a lamport balance too large/);
  });

  it('close authorities and wrapped SOL are counted', () => {
    const r = buildWalletReading(input({ tokenAccounts: [entry(1, { mint: MINT, owner: WALLET, amount: 0n, closeAuthority: AUTH }), entry(2, { mint: MINT, owner: WALLET, amount: 0n, native: 2_039_280n })] }));
    expect([r.counts.closeAuthorities, r.counts.nativeSol]).toEqual([1, 1]);
  });
});
