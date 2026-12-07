// R1.3: the one-transaction planner with harvests. What it builds is judged by the R0.6 policy against its own plan; what must
// never become a transaction is refused.
import { describe, expect, it } from 'vitest';

import { closeTransaction, type CloseTransaction } from '@core/close-transaction';
import { BATCH, PROGRAM_IDS } from '@core/constants';
import type { TokenAccount } from '@core/domain';
import { createGateApproved } from '@core/gate/factory';

import { consent, NO_TYPING } from './support/consent';
import { accountStateFromRaw, assembleV0, base58Of32Bytes, clientTerms, decodeMintData, decodeTransaction, fromBase64, setComputeUnitLimit, setComputeUnitPrice, verifyClosePlan, verifyForRelay, type StateMap } from '@core/solana';
import { classifyTokenAccount } from '@core/wallet-reading';
import { sendInput } from '@server/api/inputs';

import { loadFixture } from './support/fixtures';
import { addressFrom, EXT, mintBytes, TOKEN, TOKEN_2022, tokenAccountBytes } from './support/token-bytes';

const USER = addressFrom(10);
const FEE_MINT = addressFrom(11);
const OTHER_FEE_MINT = addressFrom(12);
const PLAIN_MINT = addressFrom(13);
const BLOCKHASH = '1'.repeat(32);

interface Spec {
  readonly mint?: string;
  readonly amount?: bigint;
  readonly withheld?: bigint;
  readonly state?: 'frozen';
  readonly owner?: string;
}

function account(n: number, spec: Spec = {}): TokenAccount {
  const program = spec.withheld === undefined && spec.mint === undefined ? 'token' : 'token-2022';
  const mint = spec.mint ?? (program === 'token' ? PLAIN_MINT : FEE_MINT);
  const decoded = decodeMintData(mintBytes({ decimals: 6, ...(program === 'token' ? {} : { extensions: [EXT.transferFeeConfig()] }) }), program);
  if (!decoded.ok) throw new Error('mint');
  const owner = spec.owner ?? USER;
  const data = tokenAccountBytes({ mint, owner, amount: spec.amount ?? 0n, ...(spec.state ? { state: spec.state } : {}), ...(spec.withheld === undefined ? {} : { extensions: [EXT.transferFeeAmount(spec.withheld)] }) });
  return classifyTokenAccount({ pubkey: addressFrom(100 + n), program, chain: { owner: program === 'token' ? TOKEN : TOKEN_2022, lamports: 2_157_600n, data }, wallet: owner, mintRead: () => ({ ok: true, mint: decoded.value }), nowMs: 1_800_000_000_000 });
}

const approve = (a: TokenAccount, amount = a.amount as bigint) =>
  consent(createGateApproved({ ask: NO_TYPING, expiresAt: Number.MAX_SAFE_INTEGER, account: a.address, mint: a.mint as NonNullable<TokenAccount['mint']>, rawAmount: amount as NonNullable<TokenAccount['amount']>, decimals: a.decimals as number, program: a.program }));

const assemble = (instructions: CloseTransaction['instructions']) => assembleV0({ feePayer: USER, blockhash: BLOCKHASH, lastValidBlockHeight: 1n, instructions });
const verdict = (t: CloseTransaction) => verifyForRelay(decodeTransaction(assemble(t.instructions).bytes), { purpose: t.purpose, user: USER, plan: clientTerms(t.plan) });

/** Instruction names by their first bytes: 9 close, 15 burnChecked, 26 then 4 harvest. */
const names = (t: CloseTransaction) => t.instructions.map((i) => (i.data[0] === 9 ? 'close' : i.data[0] === 15 ? 'burn' : i.data[0] === 26 && i.data[1] === 4 ? 'harvest' : '?'));

describe('one transaction with harvests', () => {
  it('closes only: one harvest per fee mint with all its accounts, before the closes; the policy accepts it', () => {
    const t = closeTransaction(USER, [account(1), account(2, { withheld: 5n }), account(3, { mint: OTHER_FEE_MINT, withheld: 1n }), account(4, { withheld: 9n }), account(5, { withheld: 0n })]);
    expect(t.purpose).toBe('close');
    expect(names(t)).toEqual(['harvest', 'harvest', 'close', 'close', 'close', 'close', 'close']);
    expect(t.plan.harvests).toEqual([
      { mint: FEE_MINT, sources: [addressFrom(102), addressFrom(104)] },
      { mint: OTHER_FEE_MINT, sources: [addressFrom(103)] },
    ]);
    expect(t.instructions[0]?.accounts.every((a) => a.role === 'writable')).toBe(true); // no signer: harvest needs no authority
    expect(t.instructions[0]?.programId).toBe(PROGRAM_IDS.token2022);
    expect(verdict(t)).toEqual({ ok: true });
  });

  it('a funded account: burn, harvest, close, in that order', () => {
    const funded = account(1, { withheld: 5n, amount: 7n });
    const t = closeTransaction(USER, [funded], [approve(funded)], 0);
    expect([t.purpose, names(t)]).toEqual(['burn-close', ['burn', 'harvest', 'close']]);
    expect(verdict(t)).toEqual({ ok: true });
  });

  it('the policy rejects it when the plan does not name the harvest, or names one that is missing', () => {
    const t = closeTransaction(USER, [account(1, { withheld: 5n })]);
    expect(verdict({ ...t, plan: { ...t.plan, harvests: [] } })).toMatchObject({ ok: false });
    expect(verdict({ ...t, instructions: t.instructions.slice(1) })).toMatchObject({ ok: false });
  });

  const funded = account(1, { amount: 7n });
  it.each<[string, () => unknown, string]>([
    ['no accounts', () => closeTransaction(USER, []), 'empty'],
    ['more closes than a transaction takes', () => closeTransaction(USER, Array.from({ length: BATCH.maxClosesPerTransaction + 1 }, (_, i) => account(i))), 'too-many'],
    ['the same account twice', () => closeTransaction(USER, [account(1), account(1)]), 'duplicate'],
    ['an account of another owner', () => closeTransaction(USER, [account(1, { owner: addressFrom(50) })]), 'not-the-users'],
    ['a holding without a burn', () => closeTransaction(USER, [funded]), 'wrong-outcome'],
    ['a blocked account', () => closeTransaction(USER, [account(1, { amount: 7n, state: 'frozen' })]), 'wrong-outcome'],
    ['an empty account in a burn transaction', () => closeTransaction(USER, [funded, account(2)], [approve(funded), approve(account(2), 0n)], 0), 'wrong-outcome'],
    ['a burn of less than the balance', () => closeTransaction(USER, [funded], [approve(funded, 6n)], 0), 'burn-mismatch'],
    ['a burn for another account', () => closeTransaction(USER, [funded], [approve(account(2, { amount: 7n }))], 0), 'burn-mismatch'],
    ['fewer burns than accounts', () => closeTransaction(USER, [funded, account(2, { amount: 1n })], [approve(funded)], 0), 'burn-mismatch'],
  ])('refuses %s', (_name, build, code) => {
    expect(build).toThrow(expect.objectContaining({ code }));
  });
});

describe('size and the relay with many fee mints', () => {
  const group = (n: number, mintOf: (i: number) => string) => closeTransaction(USER, Array.from({ length: n }, (_, i) => account(i, { mint: mintOf(i), withheld: 1n })));
  const ownMint = (i: number) => addressFrom(500 + i);
  const sizeWithBudget = (t: CloseTransaction) => assemble([setComputeUnitLimit(200_000), setComputeUnitPrice(1n), ...t.instructions]).size;

  it('bytes limit a batch long before the count of 24: 17 plain closes, 15 sharing a fee mint, 8 with a fee mint each', () => {
    const plain = (n: number) => closeTransaction(USER, Array.from({ length: n }, (_, i) => account(i)));
    for (const [fits, build] of [[17, plain], [15, (n: number) => group(n, () => FEE_MINT)], [8, (n: number) => group(n, ownMint)]] as const) {
      expect(sizeWithBudget(build(fits))).toBeLessThanOrEqual(BATCH.planningLimitBytes);
      expect(() => build(fits + 1)).toThrow(expect.objectContaining({ code: 'too-large' }));
    }
  });

  it('the relay takes a plan with more harvests than the burn-pair cap (a transaction within the network size can hold them)', () => {
    const closes = Array.from({ length: 11 }, (_, i) => ({ account: addressFrom(100 + i), program: 'token-2022' }));
    const harvests = closes.map((c, i) => ({ mint: addressFrom(500 + i), sources: [c.account] }));
    const t = group(1, ownMint);
    const body = { purpose: 'close', user: USER, transaction: assemble(t.instructions).base64, prepared: assemble(t.instructions).base64, plan: { closes, burns: [], harvests } };
    expect(sendInput.safeParse(body).success).toBe(true);
  });
});

// What Helius answered on 2026-12-07 for the two withheld-fee accounts of a real wallet (test/live/r13.live.test.ts).
describe('the recorded harvests of a real wallet', () => {
  const REAL = '4mAeCBbUuRotXviibCCUQb6suij7fWoVv7sZvwvyG5XW';
  interface Wire {
    owner: string;
    lamports: number;
    data: [string, string];
  }
  const rows = (name: string) => {
    const fixture = loadFixture('helius', name);
    const request = fixture.provenance.requestBody as { params: unknown[] };
    const value = (JSON.parse(String(fixture.response.bodyText)) as { result: { value: unknown } }).result.value;
    return { params: request.params, value };
  };
  const before = (() => {
    const { params, value } = rows('r13-pre-state');
    return new Map((params[0] as string[]).map((a, i) => [a, (value as Wire[])[i] as Wire]));
  })();
  const mintRead = (m: string) => {
    const decoded = decodeMintData(fromBase64((before.get(m) as Wire).data[0]), 'token-2022');
    if (!decoded.ok) throw new Error('mint');
    return decoded;
  };
  const read = (address: string) => {
    const row = before.get(address) as Wire;
    return classifyTokenAccount({ pubkey: address, program: 'token-2022', chain: { owner: row.owner, lamports: BigInt(row.lamports), data: fromBase64(row.data[0]) }, wallet: REAL, mintRead: (m) => ({ ok: true, mint: mintRead(m).value }), nowMs: 1_800_000_000_000 });
  };
  const withheld = (data: Uint8Array) => {
    const decoded = decodeMintData(data, 'token-2022');
    const config = decoded.ok ? decoded.value.extensions.find((e) => e.kind === 'transferFeeConfig') : undefined;
    return config?.kind === 'transferFeeConfig' ? config.withheldAmount : null;
  };
  const states = (addresses: string[], values: (Wire | null)[]): StateMap =>
    new Map(addresses.map((a, i) => {
      const row = values[i];
      return [a, row ? accountStateFromRaw({ address: a, lamports: BigInt(row.lamports), owner: row.owner, data: fromBase64(row.data[0]), decodeAddress: base58Of32Bytes }) : null];
    }));

  it.each([
    ['r13-harvest-close', 'EFMMqv87LykaCF37cAdiSnLcroMfJZAJ4at3Smg1qn84', 40_000_000n],
    ['r13-harvest-burn-close', '9fCbaX96No6P54Kk8qcEMmtni48TpbXUb43eSxV5UWHT', 6_594_450_518n],
  ])('%s: the product builds the very bytes that were simulated, and the recorded result passes the delta check', (name, address, fee) => {
    const account = read(address);
    const t = closeTransaction(REAL, [account], account.amount === 0n ? [] : [approve(account)], 0);
    const assembled = assembleV0({ feePayer: REAL, blockhash: BLOCKHASH, lastValidBlockHeight: 1n, instructions: t.instructions });
    const { params, value } = rows(name);
    expect(assembled.base64).toBe(params[0]);
    const addresses = (params[1] as { accounts: { addresses: string[] } }).accounts.addresses;
    const result = value as { err: unknown; accounts: (Wire | null)[] };
    expect(result.err).toBeNull();
    const pre = states(addresses, addresses.map((a) => before.get(a) ?? null));
    const post = states(addresses, result.accounts);
    expect(verifyClosePlan(decodeTransaction(assembled.bytes), t.purpose, clientTerms(t.plan), pre, post, { maxBytes: BATCH.planningLimitBytes })).toEqual({ ok: true });
    const mint = account.mint as string;
    const after = withheld(fromBase64((result.accounts[addresses.indexOf(mint)] as Wire).data[0]));
    expect((after as bigint) - (withheld(fromBase64((before.get(mint) as Wire).data[0])) as bigint)).toBe(fee);
  });
});
