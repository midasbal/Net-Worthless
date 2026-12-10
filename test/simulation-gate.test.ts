// R1.5: the simulation gate, over the chain model of test/support/chain-model.ts.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { ReadError, type RpcCall } from '@client/account-reader';
import { planBatches } from '@core/batch-planner';
import { prepareNextWave, type GateOptions, type GateResult } from '@client/simulation-gate';
import { covers, fundingFor, walletRentMinimum } from '@core/funding';
import { RUN_TEXT } from '@core/copy/run';
import { createGateApproved } from '@core/gate/factory';

import { consent, NO_TYPING } from './support/consent';
import { blameOf } from '@core/simulation-failure';
import { closeAccount, harvestWithheldTokensToMint, setComputeUnitLimit } from '@core/solana';

import { account, chain, FEE_MINT, MINIMUM, OWNER, PLAIN_MINT, RENT, SYSVAR, sysvarOf, type Token } from './support/chain-model';

const gate = (c: { rpc: RpcCall }, options: GateOptions = {}, sleeps: number[] = []) =>
  prepareNextWave(OWNER, { rpc: c.rpc, clock: { now: () => 1_800_000_000_000 }, sleep: async (ms) => void sleeps.push(ms), random: () => 0.5, pause: async () => {} }, options);
const empties = (n: number, from = 0): Record<number, Token> => Object.fromEntries(Array.from({ length: n }, (_, i) => [from + i, {}]));
const planned = (r: GateResult) => (r.kind === 'ready' ? r.wave.flatMap((c) => c.transaction.accounts.map((a) => a.address as string)) : []);
const reads = (calls: string[]) => calls.filter((c) => c === 'getTokenAccountsByOwnerV2').length / 2;
const burnOf = (n: number, amount: bigint) => consent(createGateApproved({ ask: NO_TYPING, expiresAt: Number.MAX_SAFE_INTEGER, account: account(n) as never, mint: PLAIN_MINT as never, rawAmount: amount as never, decimals: 6, program: 'token' }));

describe('when all is well', () => {
  it('returns the first wave, each transaction simulated and verified, after one read', async () => {
    const c = chain({ ...empties(30), 40: { withheld: 7n } });
    const r = await gate(c);
    expect(r).toMatchObject({ kind: 'ready', bootstrap: false, rebuilds: 0, leftOut: [] });
    if (r.kind !== 'ready') return;
    expect(r.wave.map((x) => x.failure)).toEqual([null, null]);
    expect(planned(r)).toHaveLength(31);
    expect(reads(c.calls)).toBe(1);
  });

  it('has nothing to do for a wallet with nothing closable', async () => {
    expect(await gate(chain({ 1: { amount: 5n } }))).toMatchObject({ kind: 'nothing-to-do' });
  });
});

describe('a failure is blamed on its account, and the plan is built again from a new read', () => {
  const rebuilt = (r: GateResult) => (r.kind === 'ready' ? [r.rebuilds, r.leftOut] : [r.kind]);

  it('error 17: a holding frozen after the read; the new read says why', async () => {
    const c = chain({ 5: { amount: 9n } }, { afterFirstRead: (s) => s.set(5, { amount: 9n, frozen: true }) });
    const r = await gate(c, { burns: [burnOf(5, 9n)] });
    expect(r).toMatchObject({ kind: 'nothing-to-do', rebuilds: 1, leftOut: [{ account: account(5), reason: "The token's issuer froze it, so nothing can be moved or burned. Its rent stays in the account." }] });
  });

  it('error 35: a withheld fee that arrived after the read poisons the batch; the batch is repaired without it', async () => {
    const c = chain({ ...empties(5), 7: { fee: true } }, { afterFirstRead: (s) => s.set(7, { withheld: 3n }) });
    const r = await gate(c);
    expect(rebuilt(r)).toEqual([1, [{ account: account(7), reason: 'It holds transfer fees that were not moved out. Its rent stays in the account.' }]]);
    expect(planned(r).sort()).toEqual([0, 1, 2, 3, 4].map(account).sort());
    expect(reads(c.calls)).toBe(2);
  });

  it('error 35 after a harvest that passed over a source: the account being closed is blamed, not the harvest', async () => {
    const c = chain({ 1: { withheld: 4n }, 2: { withheld: 4n, skipsHarvest: true }, 3: {} });
    const r = await gate(c);
    expect(rebuilt(r)).toEqual([1, [{ account: account(2), reason: 'It holds transfer fees that were not moved out. Its rent stays in the account.' }]]);
    expect(planned(r).sort()).toEqual([account(1), account(3)].sort());
  });

  it('a stale read: closed elsewhere, or holding tokens again, is left out by the newer read before anything is simulated', async () => {
    for (const [change, gone, reason] of [
      [(s: Map<number, Token>) => void s.delete(1), 1, 'It was already closed.'],
      [(s: Map<number, Token>) => void s.set(2, { amount: 1n }), 2, 'It holds tokens again, so it cannot be closed. Its rent stays in the account.'],
    ] as const) {
      const c = chain(empties(3), { afterFirstRead: change });
      const r = await gate(c);
      expect(rebuilt(r)).toEqual([0, [{ account: account(gone), reason }]]);
      expect(planned(r)).toHaveLength(2);
      // One simulation: of the plan made after the account was left out.
      expect(c.calls.filter((m) => m === 'simulateTransaction')).toHaveLength(1);
    }
  });

  it('a burn whose balance moved since it was approved is not simulated: it must be gated again', async () => {
    const c = chain({ 5: { amount: 9n } }, { afterFirstRead: (s) => s.set(5, { amount: 10n }) });
    const r = await gate(c, { burns: [burnOf(5, 9n)] });
    expect(r).toMatchObject({ kind: 'nothing-to-do', leftOut: [{ account: account(5), reason: RUN_TEXT.checkLapsed }] });
    expect(c.calls).not.toContain('simulateTransaction');
  });

  it('stops after two rebuilds when failures keep coming, and says what it had found', async () => {
    const r = await gate(chain({ 1: { refuses: 99 }, 2: { refuses: 99 }, 3: { refuses: 99 }, 4: {} }));
    expect(r).toMatchObject({ kind: 'stopped', cause: 'kept-failing', rebuilds: 2 });
    expect(r.leftOut.map((l) => l.account).sort()).toEqual([1, 2, 3].map(account).sort());
  });

  it('carries what it left out into the next call of the run', async () => {
    const c = chain(empties(3));
    expect(planned(await gate(c, { leftOut: [{ account: account(1), reason: 'before' }] })).sort()).toEqual([account(0), account(2)].sort());
  });
});

describe('what stops it', () => {
  it.each([
    ['an error at a compute-budget instruction', { InstructionError: [0, { Custom: 1 }] }],
    ['a privilege error', { InstructionError: [3, 'PrivilegeEscalation'] }],
    ['a transaction error it does not know', 'MaxLoadedAccountsDataSizeExceeded'],
  ])('%s: nothing is offered', async (_name, simulationError) => {
    const r = await gate(chain(empties(2), { simulationError }));
    expect(r).toMatchObject({ kind: 'stopped', cause: 'unexpected', rebuilds: 0, leftOut: [] });
  });

  it('a simulation that passes but does not do what was planned: read once more, then refuse', async () => {
    const c = chain(empties(2), { shortBy: 1n });
    expect(await gate(c)).toMatchObject({ kind: 'stopped', cause: 'mismatch', detail: 'returned_lamports_mismatch', rebuilds: 1, leftOut: [] });
    expect(reads(c.calls)).toBe(2);
  });

  it('retries what may pass by itself, honouring retry-after, and not what will not', async () => {
    const failing = (error: ReadError, times: number) => {
      const c = chain(empties(1));
      let n = 0;
      const rpc: RpcCall = async (body) => {
        if (n < times) {
          n += 1;
          throw error;
        }
        return c.rpc(body);
      };
      return { rpc };
    };
    const slept: number[] = [];
    expect(await gate(failing(new ReadError('api_error', 'rate_limited', { retryAfterMs: 7_000 }), 2), {}, slept)).toMatchObject({ kind: 'ready' });
    expect(slept).toEqual([7_000, 7_000]);
    expect(await gate(failing(new ReadError('api_error', 'rpc_error', { rpcCode: -32005 }), 1))).toMatchObject({ kind: 'ready' });
    const waits: number[] = [];
    expect(await gate(failing(new ReadError('network'), 99), {}, waits)).toMatchObject({ kind: 'stopped', cause: 'network' });
    // The two programs are read side by side, so each step of the backoff shows twice; five attempts, four waits each.
    expect(waits).toEqual([1_000, 1_000, 2_000, 2_000, 4_000, 4_000, 8_000, 8_000]);
    const none: number[] = [];
    expect(await gate(failing(new ReadError('api_error', 'upstream_malformed'), 99), {}, none)).toMatchObject({ kind: 'stopped', cause: 'unexpected' });
    expect(none).toEqual([]);
  });
});

describe('low SOL', () => {
  // 17 closes and 9 closes. Limits with the guard room are 21,950 and 19,550 units, so at 1,000,000 micro-lamports a unit the
  // fees are 26,950 and 24,550 lamports; with the limit raised as far as a wallet is allowed for, 42,733 and 38,930.
  const wallet = (balance: bigint) => chain(empties(26), { balance, estimate: 1_000_000 });

  it('covered: the whole wave', async () => {
    const r = await gate(wallet(MINIMUM + 42_733n));
    expect(r).toMatchObject({ kind: 'ready', bootstrap: false });
    expect(r.kind === 'ready' && r.wave).toHaveLength(2);
  });

  it('bootstrap: one affordable transaction alone, and the rest once its rent is in the wallet', async () => {
    const c = wallet(MINIMUM + 38_930n);
    const first = await gate(c);
    expect(first).toMatchObject({ kind: 'ready', bootstrap: true });
    if (first.kind !== 'ready') return;
    expect(first.wave.map((x) => [x.transaction.feeLamports, x.transaction.maxFeeLamports])).toEqual([[24_550n, 38_930n]]);
    expect(first.notices[0]).toMatch(/one transaction goes first/);
    c.confirm(first);
    const second = await gate(c);
    expect(second).toMatchObject({ kind: 'ready', bootstrap: false });
    expect(planned(second)).toHaveLength(17);
  });

  it('below the priority fee: the first one goes without it', async () => {
    const r = await gate(wallet(MINIMUM + 5_000n));
    expect(r).toMatchObject({ kind: 'ready', bootstrap: true });
    if (r.kind !== 'ready') return;
    expect(r.wave.map((x) => [x.transaction.feeLamports, x.transaction.accounts.length])).toEqual([[5_000n, 17]]);
    expect(r.notices[1]).toMatch(/no priority fee/);
  });

  it('the one without a priority fee keeps it off when its compute limit has to be raised', async () => {
    const r = await gate(chain(empties(26), { balance: MINIMUM + 5_000n, estimate: 1_000_000, units: 20_000 }));
    expect(r).toMatchObject({ kind: 'ready', bootstrap: true });
    expect(r.kind === 'ready' && r.wave.map((x) => [x.limitRaised, x.transaction.computeUnitLimit, x.transaction.feeLamports])).toEqual([[true, 24_000 + 16_400, 5_000n]]);
  });

  it('below that: exactly how much SOL, and why', async () => {
    expect(await gate(wallet(MINIMUM + 4_999n))).toMatchObject({ kind: 'needs-sol', shortfallLamports: 1n });
    const none = await gate(wallet(0n));
    expect(none).toMatchObject({ kind: 'needs-sol', shortfallLamports: MINIMUM + 5_000n });
    expect(none.kind === 'needs-sol' && none.explanation).toBe('Add at least 0.00089588 SOL to this wallet. The first transaction costs 0.000005 SOL, and the network requires a wallet that pays a fee to keep at least 0.00089088 SOL. The rent you get back covers everything after that.');
  });

  it('the minimum is read from the Rent sysvar', () => {
    expect(walletRentMinimum(SYSVAR)).toBe(MINIMUM);
    expect(walletRentMinimum(SYSVAR.subarray(1))).toBeNull();
  });

  it('and follows the network: the sysvar of 2026-12-11 (2,575 per byte-year, one year) gives what getMinimumBalanceForRentExemption answered', () => {
    const now = sysvarOf(2_575n);
    expect([walletRentMinimum(now), walletRentMinimum(now, 165n)]).toEqual([329_600n, 754_475n]);
    // The threshold is read too, not assumed: the same rate over two years doubles it.
    expect(walletRentMinimum(sysvarOf(2_575n, 2))).toBe(659_200n);
    expect(walletRentMinimum(sysvarOf(0n))).toBeNull();
    expect(walletRentMinimum(sysvarOf(2_575n, 0))).toBeNull();
  });

  it.each<[string, bigint, boolean]>([
    ['not even the fee', 4_999n, false],
    ['exactly the fee: left with nothing, which is allowed', 5_000n, true],
    ['a wallet that was already under the minimum may stay under it', MINIMUM - 1n, true],
    ['at the minimum: the fee would leave it under', MINIMUM, false],
    ['one lamport short of the minimum plus the fee', MINIMUM + 4_999n, false],
    ['the minimum plus the fee', MINIMUM + 5_000n, true],
  ])('the fee payer rule, %s', (_name, balance, ok) => {
    expect(covers(balance, 5_000n, MINIMUM)).toBe(ok);
  });
});

describe('which account an error means', () => {
  const close = (n: number) => closeAccount({ account: account(n), destination: OWNER, owner: OWNER, program: 'token-2022' });
  const instructions = [setComputeUnitLimit(1), harvestWithheldTokensToMint({ mint: FEE_MINT, sources: [account(1), account(2)] }), close(1), close(2)];

  it.each<[string, unknown, object]>([
    ['at a close', { InstructionError: [3, { Custom: 35 }] }, { kind: 'accounts', accounts: [account(2)], code: 35 }],
    ['at a harvest, which fails as a whole for its mint', { InstructionError: [1, 'InvalidAccountData'] }, { kind: 'accounts', accounts: [account(1), account(2)], code: 'InvalidAccountData' }],
    ['at the compute budget', { InstructionError: [0, { Custom: 1 }] }, { kind: 'unexpected' }],
    ['past the end', { InstructionError: [9, { Custom: 1 }] }, { kind: 'unexpected' }],
    ['the fee payer cannot pay', 'InsufficientFundsForFee', { kind: 'fee-payer' }],
    ['the fee payer would drop under the minimum', { InsufficientFundsForRent: { account_index: 0 } }, { kind: 'fee-payer' }],
    ['another account under the minimum', { InsufficientFundsForRent: { account_index: 2 } }, { kind: 'unexpected' }],
  ])('%s', (_name, err, expected) => {
    expect(blameOf(err, instructions)).toEqual(expected);
  });
});

describe('why closing first can never rescue a burn (R4.3)', () => {
  it('at every balance and price, a wallet that cannot pay for a burn cannot pay for a close either', () => {
    const held = (amount: bigint) => ({ address: account(1), program: 'token', mint: PLAIN_MINT, owner: OWNER, amount, decimals: 6, lamports: RENT, closeAuthority: null, frozen: false, isNative: false, condition: { kind: amount === 0n ? 'closable-empty' : 'holding' }, flags: [], accountExtensions: [], mintExtensions: [], delegate: null }) as never;
    const burn = consent(createGateApproved({ account: account(1) as never, mint: PLAIN_MINT as never, rawAmount: 5n as never, decimals: 6, program: 'token', expiresAt: Number.MAX_SAFE_INTEGER, ask: NO_TYPING }));
    const reading = (amount: bigint) => ({ owner: OWNER, ownerKind: 'wallet', accounts: [held(amount)] }) as never;
    // Planned once per price (none, low, ordinary, over the cap); the balance is what varies.
    const plans = [null, 1_000, 100_000, 50_000_000].map((price) => ({ burns: planBatches({ reading: reading(5n), burns: [burn], nowMs: 0, priorityEstimate: price }).burns, closes: planBatches({ reading: reading(0n), priorityEstimate: price }).closes }));
    expect(plans.map((p) => [p.burns.length, p.closes.length])).toEqual([[1, 1], [1, 1], [1, 1], [1, 1]]);
    let short = 0;
    fc.assert(
      fc.property(fc.oneof(fc.bigInt({ min: 0n, max: 100_000n }), fc.bigInt({ min: MINIMUM - 100_000n, max: MINIMUM + 100_000n })), fc.constantFrom(...plans), (balance, { burns, closes }) => {
        if (fundingFor(burns, balance, MINIMUM).kind !== 'needs-sol') return;
        short += 1;
        expect(fundingFor(closes, balance, MINIMUM).kind).toBe('needs-sol');
      }),
      { numRuns: 600, seed: 43 },
    );
    expect(short).toBeGreaterThan(0);
  });
});

