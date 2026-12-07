// R1.5: the simulation gate. The chain here is a small model written for the test: it refuses what the token programs refuse
// (codes 11, 17, 35, a gone account) and applies the runtime's fee-payer rule. It lets the gate's loop run; that the real chain
// answers the same way is what the live run shows.
import { describe, expect, it } from 'vitest';

import { ReadError, type RpcCall } from '@client/account-reader';
import { prepareNextWave, type GateOptions, type GateResult } from '@client/simulation-gate';
import { PROGRAM_IDS, RENT_SYSVAR } from '@core/constants';
import { covers, walletRentMinimum } from '@core/funding';
import { createGateApproved } from '@core/gate-factory';
import { blameOf } from '@core/simulation-failure';
import { closeAccount, closedAccountsOf, decodeTransaction, feeLamportsOf, fromBase64, harvestWithheldTokensToMint, setComputeUnitLimit, toBase64 } from '@core/solana';

import { addressFrom, EXT, mintBytes, TOKEN, TOKEN_2022, tokenAccountBytes, u64 } from './support/token-bytes';

const OWNER = addressFrom(10);
const RENT = 2_039_280n;
/** 6,960 lamports per byte-year, 1 year: an empty account's minimum is 890,880. */
const SYSVAR = (() => {
  const years = new Uint8Array(8);
  new DataView(years.buffer).setFloat64(0, 1, true);
  return Uint8Array.from([...u64(6_960n), ...years, 50]);
})();
const MINIMUM = 890_880n;

interface Token {
  amount?: bigint;
  frozen?: boolean;
  withheld?: bigint;
  /** A Token-2022 account of the fee mint (it can hold withheld fees). */
  fee?: boolean;
  /** The harvest passes over it without failing, as the program does with a wrong source. */
  skipsHarvest?: boolean;
  /** The program refuses to close it with this code, though a read shows nothing wrong. */
  refuses?: number;
}

const FEE_MINT = addressFrom(12);
const PLAIN_MINT = addressFrom(11);
const account = (n: number) => addressFrom(10_000 + n);

function chain(tokens: Record<number, Token>, options: { balance?: bigint; estimate?: number; afterFirstRead?: (c: Map<number, Token>) => void; shortBy?: bigint; simulationError?: unknown; units?: number } = {}) {
  const state = new Map(Object.entries(tokens).map(([n, t]) => [Number(n), { ...t }]));
  let balance = options.balance ?? 1_000_000_000n;
  let reads = 0;
  const calls: string[] = [];
  const isFee = (t: Token) => t.fee === true || t.withheld !== undefined;
  const wireOf = (address: string, over?: bigint): unknown => {
    const wire = (owner: string, lamports: bigint, data: Uint8Array) => ({ lamports: String(lamports), owner, data: [toBase64(data), 'base64'] });
    if (address === OWNER) return (over ?? balance) === 0n ? null : wire(PROGRAM_IDS.system, over ?? balance, new Uint8Array(0));
    if (address === RENT_SYSVAR) return wire('Sysvar1111111111111111111111111111111111111', 1_009_200n, SYSVAR);
    if (address === PLAIN_MINT) return wire(TOKEN, 1_461_600n, mintBytes({ decimals: 6 }));
    if (address === FEE_MINT) return wire(TOKEN_2022, 1_461_600n, mintBytes({ decimals: 6, extensions: [EXT.transferFeeConfig()] }));
    for (const [n, t] of state) {
      if (account(n) !== address) continue;
      const data = tokenAccountBytes({ mint: isFee(t) ? FEE_MINT : PLAIN_MINT, owner: OWNER, amount: t.amount ?? 0n, ...(t.frozen ? { state: 'frozen' as const } : {}), ...(isFee(t) ? { extensions: [EXT.transferFeeAmount(t.withheld ?? 0n)] } : {}) });
      return wire(isFee(t) ? TOKEN_2022 : TOKEN, RENT, data);
    }
    return null;
  };

  function simulate(base64: string, addresses: string[]) {
    const tx = decodeTransaction(fromBase64(base64));
    const fee = feeLamportsOf(tx);
    const fail = (err: unknown) => ({ value: { err, logs: [], unitsConsumed: 100, accounts: null } });
    if (options.simulationError !== undefined) return fail(options.simulationError);
    if (balance === 0n) return fail('AccountNotFound');
    if (!covers(balance, fee, MINIMUM)) return fail(balance < fee ? 'InsufficientFundsForFee' : { InsufficientFundsForRent: { account_index: 0 } });
    const after = new Map([...state].map(([n, t]) => [account(n), { ...t }]));
    let wallet = balance - fee;
    for (const [index, instruction] of tx.instructions.entries()) {
      const refuse = (code: number | string) => fail({ InstructionError: [index, typeof code === 'number' ? { Custom: code } : code] });
      const [kind, sub] = instruction.data;
      if (instruction.programId === PROGRAM_IDS.computeBudget) continue;
      if (kind === 26 && sub === 4) {
        for (const source of instruction.accounts.slice(1)) {
          const t = after.get(source.address);
          if (t && !t.skipsHarvest) t.withheld = 0n;
        }
        continue;
      }
      const address = instruction.accounts[0]?.address as string;
      const t = after.get(address);
      if (!t) return refuse('IncorrectProgramId');
      if (kind === 15) {
        if (t.frozen) return refuse(17);
        const amount = new DataView(instruction.data.buffer, instruction.data.byteOffset).getBigUint64(1, true);
        if ((t.amount ?? 0n) < amount) return refuse(1);
        t.amount = (t.amount ?? 0n) - amount;
      } else {
        if ((t.amount ?? 0n) !== 0n) return refuse(11);
        if ((t.withheld ?? 0n) > 0n) return refuse(35);
        if (t.refuses !== undefined) return refuse(t.refuses);
        after.delete(address);
        wallet += RENT;
      }
    }
    const closed = new Set(closedAccountsOf(tx));
    return { value: { err: null, logs: [], unitsConsumed: options.units ?? 100, accounts: addresses.map((a) => (closed.has(a) ? null : a === OWNER ? wireOf(OWNER, wallet - (options.shortBy ?? 0n)) : wireOf(a))) } };
  }

  const rpc: RpcCall = async (body) => {
    const method = String(body['method']);
    calls.push(method);
    if (method === 'getTokenAccountsByOwnerV2') {
      const mine = [...state].filter(([, t]) => (isFee(t) ? 'token-2022' : 'token') === body['program']);
      return { context: { slot: 1 }, value: { accounts: mine.map(([n]) => ({ pubkey: account(n), account: wireOf(account(n)) })), paginationKey: null } };
    }
    if (method === 'getMultipleAccounts') return { value: (body['addresses'] as string[]).map((a) => wireOf(a)) };
    if (method === 'getPriorityFeeEstimate') {
      reads += 1;
      if (reads === 1) options.afterFirstRead?.(state);
      return { priorityFeeEstimate: options.estimate ?? 1_000 };
    }
    return simulate(String(body['transaction']), body['accounts'] as string[]);
  };
  /** As if the wave had been signed and had confirmed. */
  const confirm = (result: GateResult) => {
    if (result.kind !== 'ready') throw new Error(result.kind);
    for (const { transaction, walletAfter } of result.wave) {
      for (const c of transaction.plan.closes) for (const n of state.keys()) if (account(n) === c.account) state.delete(n);
      balance = walletAfter as bigint;
    }
  };
  return { rpc, calls, state, confirm };
}

const gate = (c: { rpc: RpcCall }, options: GateOptions = {}, sleeps: number[] = []) =>
  prepareNextWave(OWNER, { rpc: c.rpc, clock: { now: () => 1_800_000_000_000 }, sleep: async (ms) => void sleeps.push(ms), random: () => 0.5, pause: async () => {} }, options);
const empties = (n: number, from = 0): Record<number, Token> => Object.fromEntries(Array.from({ length: n }, (_, i) => [from + i, {}]));
const planned = (r: GateResult) => (r.kind === 'ready' ? r.wave.flatMap((c) => c.transaction.accounts.map((a) => a.address as string)) : []);
const reads = (calls: string[]) => calls.filter((c) => c === 'getTokenAccountsByOwnerV2').length / 2;
const burnOf = (n: number, amount: bigint) => createGateApproved({ account: account(n) as never, mint: PLAIN_MINT as never, rawAmount: amount as never, decimals: 6, program: 'token' });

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

  it('a stale read: closed elsewhere, and holding tokens again', async () => {
    const closed = await gate(chain(empties(3), { afterFirstRead: (s) => s.delete(1) }));
    expect(rebuilt(closed)).toEqual([1, [{ account: account(1), reason: 'It was already closed.' }]]);
    const refilled = await gate(chain(empties(3), { afterFirstRead: (s) => s.set(2, { amount: 1n }) }));
    expect(rebuilt(refilled)).toEqual([1, [{ account: account(2), reason: 'It holds tokens again, so it cannot be closed. Its rent stays in the account.' }]]);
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
  // 17 closes and 9 closes. At 1,000,000 micro-lamports a unit the fees are 10,550 and 8,150 lamports; with the limit raised as
  // far as a wallet is allowed for, 24,930 and 22,530: those are what the wallet must hold.
  const wallet = (balance: bigint) => chain(empties(26), { balance, estimate: 1_000_000 });

  it('covered: the whole wave', async () => {
    const r = await gate(wallet(MINIMUM + 24_930n));
    expect(r).toMatchObject({ kind: 'ready', bootstrap: false });
    expect(r.kind === 'ready' && r.wave).toHaveLength(2);
  });

  it('bootstrap: one affordable transaction alone, and the rest once its rent is in the wallet', async () => {
    const c = wallet(MINIMUM + 22_530n);
    const first = await gate(c);
    expect(first).toMatchObject({ kind: 'ready', bootstrap: true });
    if (first.kind !== 'ready') return;
    expect(first.wave.map((x) => [x.transaction.feeLamports, x.transaction.maxFeeLamports])).toEqual([[8_150n, 22_530n]]);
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
    expect(r.kind === 'ready' && r.wave.map((x) => [x.limitRaised, x.transaction.computeUnitLimit, x.transaction.feeLamports])).toEqual([[true, 24_000, 5_000n]]);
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
