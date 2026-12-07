// R1.2: every closability rule of DEFINITION_REVIEW D4 and of SPEC v1.4.8, as a table over accounts written byte by byte, and the
// same analysis over the recorded accounts of a real wallet.
import { describe, expect, it } from 'vitest';

import { analyzeAccount, SALE_NOT_HERE, type AccountAnalysis } from '@core/closability';
import type { TokenProgramKind } from '@core/domain';
import { decodeMintData } from '@core/solana';
import { classifyTokenAccount, type MintRead } from '@core/wallet-reading';

import { readRecorded } from './support/reader';
import { addressFrom, EXT, mintBytes, TOKEN, TOKEN_2022, tokenAccountBytes } from './support/token-bytes';

const WALLET = addressFrom(10);
const MINT = addressFrom(11);
const AUTH = addressFrom(13);
const HOOK = addressFrom(14);

interface Case {
  readonly amount?: bigint;
  readonly program?: TokenProgramKind;
  readonly account?: Partial<Parameters<typeof tokenAccountBytes>[0]>;
  readonly decimals?: number;
  readonly mint?: Uint8Array[];
  readonly noMint?: true;
}

function analyze(c: Case): AccountAnalysis {
  const program = c.program ?? (c.mint || c.account?.extensions ? 'token-2022' : 'token');
  const owner = program === 'token' ? TOKEN : TOKEN_2022;
  const decoded = decodeMintData(mintBytes({ decimals: c.decimals ?? 6, ...(c.mint ? { extensions: c.mint } : {}) }), program);
  const read: MintRead = c.noMint ? { ok: false, reason: 'missing' } : decoded.ok ? { ok: true, mint: decoded.value } : { ok: false, reason: decoded.reason };
  return analyzeAccount(
    classifyTokenAccount({ pubkey: addressFrom(99), program, chain: { owner, lamports: 2_039_280n, data: tokenAccountBytes({ mint: MINT, owner: WALLET, amount: c.amount ?? 0n, ...c.account }) }, wallet: WALLET, mintRead: () => read, nowMs: 1_800_000_000_000 }),
  );
}

const close = { kind: 'close' };
const burn = { kind: 'burn-close' };
const blocked = (...reasons: string[]) => ({ kind: 'blocked', reasons });
const keep = (reason: string) => ({ kind: 'keep', reason });
const held = 5n;
const fee = [EXT.transferFeeConfig()];
const withheld = { extensions: [EXT.transferFeeAmount(7n)] };

const TABLE: readonly [string, Case, object, 'possible' | 'not-here' | 'none'][] = [
  // empty accounts
  ['empty', {}, close, 'none'],
  ['empty and frozen', { account: { state: 'frozen' } }, close, 'none'],
  ['empty with a delegate', { account: { delegate: AUTH, delegatedAmount: 5n } }, close, 'none'],
  ['empty, the owner as close authority', { account: { closeAuthority: WALLET } }, close, 'none'],
  ['empty, someone else as close authority', { account: { closeAuthority: AUTH } }, blocked('foreign-close-authority'), 'none'],
  ['empty with a withheld fee', { mint: fee, account: withheld }, blocked('withheld-transfer-fee'), 'none'],
  ['empty with a confidential balance', { account: { extensions: [EXT.confidentialTransferAccount([33])] } }, blocked('confidential-balance'), 'none'],
  ['empty of a paused mint', { mint: [EXT.pausableConfig(true)] }, close, 'none'],
  ['empty of a closed mint', { program: 'token-2022', noMint: true }, close, 'none'],
  ['empty collectible', { decimals: 0 }, close, 'none'],
  ['empty with CPI Guard', { account: { extensions: [EXT.cpiGuard(true)] } }, close, 'none'],
  // holdings
  ['holding', { amount: held }, burn, 'possible'],
  ['holding with a delegate', { amount: held, account: { delegate: AUTH, delegatedAmount: 5n } }, burn, 'possible'],
  ['frozen holding', { amount: held, account: { state: 'frozen' } }, blocked('frozen-with-balance'), 'none'],
  ['paused holding', { amount: held, mint: [EXT.pausableConfig(true)] }, blocked('paused'), 'none'],
  ['holding with a withheld fee', { amount: held, mint: fee, account: withheld }, blocked('withheld-transfer-fee'), 'possible'],
  ['holding, someone else as close authority', { amount: held, account: { closeAuthority: AUTH } }, blocked('foreign-close-authority'), 'possible'],
  ['every blocker at once', { amount: held, mint: [...fee, EXT.pausableConfig(true)], account: { ...withheld, state: 'frozen', closeAuthority: AUTH } }, blocked('frozen-with-balance', 'paused', 'withheld-transfer-fee', 'foreign-close-authority'), 'none'],
  ['non-transferable holding', { amount: held, mint: [EXT.nonTransferable()] }, burn, 'none'],
  ['holding of a hooked token', { amount: held, mint: [EXT.transferHook(HOOK)] }, burn, 'not-here'],
  ['holding of a hook with no program', { amount: held, mint: [EXT.transferHook(null)] }, burn, 'possible'],
  ['holding with CPI Guard', { amount: held, account: { extensions: [EXT.cpiGuard(true)] } }, burn, 'not-here'],
  ['collectible holding', { amount: 1n, decimals: 0 }, keep('collectible'), 'possible'],
  ['permissioned burn', { amount: held, mint: [EXT.permissionedBurn(AUTH)] }, keep('burn-refused'), 'possible'],
  ['permissioned burn with no authority', { amount: held, mint: [EXT.permissionedBurn(null)] }, burn, 'possible'],
  ['confidential mint and burn', { amount: held, mint: [EXT.confidentialMintBurn()] }, keep('burn-refused'), 'possible'],
  ['holding with a confidential balance', { amount: held, account: { extensions: [EXT.confidentialTransferAccount([33])] } }, keep('burn-refused'), 'possible'],
  ['permanent delegate', { amount: held, mint: [EXT.permanentDelegate(AUTH)] }, burn, 'possible'],
  // native SOL
  ['empty wrapped SOL', { account: { native: 2_039_280n } }, keep('native-sol'), 'none'],
  ['wrapped SOL holding', { amount: held, account: { native: 2_039_280n } }, keep('native-sol'), 'none'],
  // what is not known
  ['unknown extension, empty', { mint: [EXT.raw(60, new Uint8Array(4))] }, blocked('unsupported-extension'), 'none'],
  ['unknown extension, holding', { amount: held, mint: [EXT.raw(60, new Uint8Array(4))] }, blocked('unsupported-extension'), 'not-here'],
  ['unknown extension, frozen holding', { amount: held, mint: [EXT.raw(60, new Uint8Array(4))], account: { state: 'frozen' } }, blocked('unsupported-extension'), 'none'],
  ['unreadable (mint not found)', { amount: held, noMint: true }, blocked('unreadable'), 'none'],
];

describe('closability, case by case', () => {
  it.each(TABLE)('%s', (_name, c, closability, sale) => {
    const result = analyze(c);
    expect(result.closability).toEqual(closability);
    expect(result.sale.kind).toBe(sale);
    expect(result.explanation).toMatch(/\.$/);
  });

  it('says why a sale is not offered here', () => {
    const sentence = (c: Case) => {
      const sale = analyze(c).sale;
      return sale.kind === 'not-here' ? sale.sentence : null;
    };
    expect(sentence({ amount: held, account: { extensions: [EXT.cpiGuard(true)] } })).toBe('Sellable elsewhere, not offered here: this account blocks transfers made through another program, which a Jupiter sale needs');
    expect(sentence({ amount: held, mint: [EXT.transferHook(HOOK)] })).toBe(SALE_NOT_HERE.transferHook);
    expect(sentence({ amount: held, mint: [EXT.raw(60, new Uint8Array(4))] })).toBe(SALE_NOT_HERE.unknownExtension);
  });
});

describe('the recorded 423 accounts of a real wallet', () => {
  it('248 close (one of them frozen), the withheld and frozen ones are blocked, nothing else is lost', async () => {
    const { reading } = await readRecorded('many');
    const count: Record<string, number> = {};
    for (const account of reading.accounts) {
      const { closability } = analyzeAccount(account);
      const key = closability.kind === 'blocked' ? `blocked:${closability.reasons.join('+')}` : closability.kind === 'keep' ? `keep:${closability.reason}` : closability.kind;
      count[key] = (count[key] ?? 0) + 1;
    }
    expect(count).toEqual({ close: 248, 'burn-close': 121, 'keep:collectible': 49, 'blocked:frozen-with-balance': 3, 'blocked:withheld-transfer-fee': 2 }); // 423 in all
  });
});
