// R1.4: the batch planner and the check of a plan. Accounts are written byte by byte and classified by the real reader code; the
// chain's answer to a simulation is modelled here (closed accounts gone, the wallet up by their lamports less the fee), so what
// these tests prove is that each planned transaction is what its plan says. The live run proves the chain agrees.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { ReadError, type RpcCall } from '@client/account-reader';
import { checkPlan, priorityEstimate } from '@client/plan-check';
import { planBatches, planBatchesInSteps, priorityPrice, raisedUnitLimit, type BatchPlan, type PlannedTransaction } from '@core/batch-planner';
import { analyzeAccount } from '@core/closability';
import { API, BATCH, PRIORITY_FEE_CAP_LAMPORTS, PROGRAM_IDS, WALLET_GUARD_UNITS } from '@core/constants';
import type { TokenAccount, TokenProgramKind } from '@core/domain';
import { createGateApproved } from '@core/gate/factory';

import { consent, NO_TYPING } from './support/consent';
import { accountStateFromRaw, assembleV0, base58Of32Bytes, clientTerms, closedAccountsOf, computeBudgetOf, decodeMintData, decodeTransaction, feeLamportsOf, fromBase64, toBase64, verifyClosePlan, writableAccountsOf, type StateMap } from '@core/solana';
import { classifyTokenAccount, type WalletReading } from '@core/wallet-reading';

import { addressFrom, EXT, mintBytes, TOKEN, TOKEN_2022, tokenAccountBytes } from './support/token-bytes';

const USER = addressFrom(10);
const NOW = 1_800_000_000_000;
const WALLET_LAMPORTS = 5_000_000_000n;

interface Spec {
  readonly program?: TokenProgramKind;
  readonly amount?: bigint;
  /** A fee mint number: the account holds a withheld fee of it. */
  readonly feeMint?: number;
  readonly frozen?: boolean;
  readonly lamports?: bigint;
  readonly decimals?: number;
}

interface Chain {
  readonly owner: string;
  readonly lamports: bigint;
  readonly data: Uint8Array;
}
/** Everything on the modelled chain, by address. */
const chain = new Map<string, Chain>([[USER, { owner: PROGRAM_IDS.system, lamports: WALLET_LAMPORTS, data: new Uint8Array(0) }]]);

function account(n: number, spec: Spec = {}): TokenAccount {
  const program = spec.feeMint === undefined ? (spec.program ?? 'token') : 'token-2022';
  const owner = program === 'token' ? TOKEN : TOKEN_2022;
  const mint = addressFrom(spec.feeMint === undefined ? (program === 'token' ? 11 : 12) : 2_000 + spec.feeMint);
  const mintData = mintBytes({ decimals: spec.decimals ?? 6, ...(program === 'token' ? {} : { extensions: spec.feeMint === undefined ? [EXT.metadataPointer()] : [EXT.transferFeeConfig()] }) });
  const decoded = decodeMintData(mintData, program);
  if (!decoded.ok) throw new Error('mint');
  const data = tokenAccountBytes({ mint, owner: USER, amount: spec.amount ?? 0n, ...(spec.frozen ? { state: 'frozen' as const } : {}), ...(spec.feeMint === undefined ? {} : { extensions: [EXT.transferFeeAmount(5n)] }) });
  const pubkey = addressFrom(10_000 + n);
  const lamports = spec.lamports ?? 2_039_280n;
  chain.set(pubkey, { owner, lamports, data });
  chain.set(mint, { owner, lamports: 1_461_600n, data: mintData });
  return classifyTokenAccount({ pubkey, program, chain: { owner, lamports, data }, wallet: USER, mintRead: () => ({ ok: true, mint: decoded.value }), nowMs: NOW });
}

const approve = (a: TokenAccount) => consent(createGateApproved({ ask: NO_TYPING, expiresAt: Number.MAX_SAFE_INTEGER, account: a.address, mint: a.mint as NonNullable<TokenAccount['mint']>, rawAmount: a.amount as NonNullable<TokenAccount['amount']>, decimals: a.decimals as number, program: a.program }));

const reading = (accounts: readonly TokenAccount[], over: Partial<WalletReading> = {}): WalletReading => ({ owner: USER as WalletReading['owner'], ownerKind: 'wallet', solLamports: null, readAt: NOW, accounts, pages: [], consistent: true, duplicates: 0, counts: {} as WalletReading['counts'], notices: [], ...over });
const plan = (accounts: readonly TokenAccount[], options: { burns?: readonly TokenAccount[]; estimate?: number | null } = {}) =>
  planBatches({ reading: reading(accounts), burns: (options.burns ?? []).map(approve), nowMs: 0, priorityEstimate: options.estimate === undefined ? 1_000 : options.estimate });

const many = (n: number, spec: (i: number) => Spec = () => ({}), from = 0) => Array.from({ length: n }, (_, i) => account(from + i, spec(i)));
const all = (p: BatchPlan) => [...p.closes, ...p.burns];
const sizes = (list: readonly PlannedTransaction[]) => list.map((t) => t.accounts.length).sort((a, b) => b - a);
const bytes = (t: PlannedTransaction) => assembleV0({ feePayer: USER, blockhash: '1'.repeat(32), lastValidBlockHeight: 0n, instructions: t.instructions });

type Wire = { lamports: string; owner: string; data: [string, 'base64'] };
const wire = (address: string, lamports?: bigint): Wire | null => {
  const a = chain.get(address);
  return a ? { lamports: String(lamports ?? a.lamports), owner: a.owner, data: [toBase64(a.data), 'base64'] } : null;
};
/** The modelled effect of a transaction on the accounts it can write. */
function after(tx: ReturnType<typeof decodeTransaction>, addresses: readonly string[], shortBy = 0n): (Wire | null)[] {
  const closed = new Set(closedAccountsOf(tx));
  const returned = [...closed].reduce((n, a) => n + (chain.get(a)?.lamports ?? 0n), 0n);
  return addresses.map((a) => (closed.has(a) ? null : a === USER ? wire(a, WALLET_LAMPORTS + returned - feeLamportsOf(tx) - shortBy) : wire(a)));
}
const states = (addresses: readonly string[], rows: readonly (Wire | null)[]): StateMap =>
  new Map(addresses.map((address, i) => {
    const row = rows[i];
    return [address, row ? accountStateFromRaw({ address, lamports: BigInt(row.lamports), owner: row.owner, data: fromBase64(row.data[0]), decodeAddress: base58Of32Bytes }) : null];
  }));

/** Every limit of one planned transaction, and the R0.6 check against its own plan. */
function holds(t: PlannedTransaction): void {
  const tx = decodeTransaction(bytes(t).bytes);
  const addresses = writableAccountsOf(tx);
  expect(t.size).toBe(bytes(t).size);
  expect(t.size).toBeLessThanOrEqual(BATCH.planningLimitBytes);
  expect(t.accounts.length).toBeLessThanOrEqual(t.purpose === 'close' ? BATCH.maxClosesPerTransaction : BATCH.maxBurnClosePairsPerTransaction);
  expect(addresses.length).toBeLessThanOrEqual(API.maxSimulationAccounts);
  expect(computeBudgetOf(tx).limit).toBe(BigInt(t.computeUnitLimit));
  expect(t.computeUnitLimit).toBeLessThanOrEqual(BATCH.maxSwapComputeUnits);
  expect(t.feeLamports).toBe(feeLamportsOf(tx));
  expect(t.feeLamports - 5_000n).toBeLessThanOrEqual(BigInt(PRIORITY_FEE_CAP_LAMPORTS.closeOrBurn));
  expect(t.netLamports).toBe(t.rentLamports - t.feeLamports);
  expect(t.netLamports).toBeGreaterThan(0n);
  const verdict = verifyClosePlan(tx, t.purpose, clientTerms(t.plan), states(addresses, addresses.map((a) => wire(a))), states(addresses, after(tx, addresses)), { maxBytes: BATCH.planningLimitBytes });
  expect(verdict).toEqual({ ok: true });
}

describe('packing', () => {
  it('closes are limited by bytes (17 of one program in 900), burn+closes of one mint by their count of 10', () => {
    expect(sizes(plan(many(50)).closes)).toEqual([17, 17, 16]);
    const funded = many(25, () => ({ amount: 5n }));
    const p = plan(funded, { burns: funded });
    expect(sizes(p.burns)).toEqual([10, 10, 5]);
    expect(p.closes).toEqual([]);
    all(p).forEach(holds);
  });

  it('SPL and Token-2022 share a transaction, 16 at the byte limit (each program is another address)', () => {
    const p = plan(many(24, (i) => ({ program: i % 2 ? 'token' : 'token-2022' })));
    expect(sizes(p.closes)).toEqual([16, 8]);
    all(p).forEach(holds);
  });

  it('by bytes: accounts with a fee mint each fill a transaction at 8', () => {
    const p = plan(many(30, (i) => ({ feeMint: i })));
    expect(sizes(p.closes)).toEqual([8, 8, 8, 6]);
    all(p).forEach(holds);
  });

  it('accounts that share a fee mint are one harvest, and plain accounts fill the room that is left', () => {
    const p = plan([...many(10, () => ({ feeMint: 1 })), ...many(10, () => ({ feeMint: 2 }), 100), ...many(4, () => ({}), 200)]);
    expect(p.closes).toHaveLength(2);
    const harvests = p.closes.flatMap((t) => t.plan.harvests ?? []);
    expect(harvests.map((h) => h.sources.length).sort()).toEqual([10, 10]); // each mint once, with all of its accounts
    all(p).forEach(holds);
  });

  it('a fee group too big for one transaction is split, and nothing is lost', () => {
    const p = plan(many(40, () => ({ feeMint: 1 })));
    expect(sizes(p.closes)).toEqual([15, 15, 10]);
    expect(p.totals.accounts).toBe(40);
    all(p).forEach(holds);
  });
});

describe('in steps, for the browser', () => {
  it('gives the same plan, pauses between transactions and reports progress up to the total', async () => {
    const funded = many(12, () => ({ amount: 3n }), 700);
    const accounts = [...many(100), ...many(30, (i) => ({ feeMint: i }), 500), ...funded];
    const input = { reading: reading(accounts), burns: funded.map(approve), nowMs: 0, priorityEstimate: 1_000 };
    let pauses = 0;
    const seen: [number, number][] = [];
    const stepped = await planBatchesInSteps(input, { pause: async () => void (pauses += 1), onProgress: (p) => seen.push([p.done, p.total]) });
    const direct = planBatches(input);
    expect(all(stepped).map((t) => bytes(t).base64)).toEqual(all(direct).map((t) => bytes(t).base64));
    expect(pauses).toBeGreaterThanOrEqual(stepped.totals.transactions);
    expect(seen.at(-1)).toEqual([142, 142]);
    expect(seen.every(([done], i) => i === 0 || done > (seen[i - 1]?.[0] as number) || done === 0)).toBe(true);
  });
});

describe('order, determinism, waves', () => {
  const lamportsOf = (i: number) => BigInt(1_500_000 + ((i * 7919) % 97) * 10_000);

  it('does not depend on the order of the input', () => {
    const accounts = [...many(60, (i) => ({ lamports: lamportsOf(i) })), ...many(5, (i) => ({ feeMint: i % 2 }), 100), ...many(12, () => ({ amount: 3n }), 200)];
    const burns = accounts.slice(-12);
    const shape = (p: BatchPlan) => all(p).map((t) => [t.purpose, bytes(t).base64]);
    expect(shape(plan([...accounts].reverse(), { burns: [...burns].reverse() }))).toEqual(shape(plan(accounts, { burns })));
  });

  it('puts the largest return first, the richest accounts together, and closes before burns', () => {
    const empties = many(72, (i) => ({ lamports: lamportsOf(i) }));
    const rich = many(10, () => ({ amount: 5n, lamports: 90_000_000n }), 100);
    const p = plan([...empties, ...rich], { burns: rich });
    const nets = p.closes.map((t) => t.netLamports);
    expect(nets).toEqual([...nets].sort((a, b) => (a > b ? -1 : 1)));
    const poorestOfFirst = p.closes[0]?.accounts.reduce((m, a) => ((a.lamports as bigint) < m ? (a.lamports as bigint) : m), 10n ** 12n) as bigint;
    expect(p.closes.slice(1).flatMap((t) => t.accounts).every((a) => (a.lamports as bigint) <= poorestOfFirst)).toBe(true);
    // The burn returns more than any close and still comes after them: closes destroy nothing.
    expect(p.burns[0]?.netLamports).toBeGreaterThan(nets[0] as bigint);
    expect(p.waves.flat().map((t) => t.purpose)).toEqual(['close', 'close', 'close', 'close', 'close', 'burn-close']);
  });

  it('cuts waves of at most eight that never mix closes and burns', () => {
    const funded = many(5, () => ({ amount: 1n }), 500);
    const p = plan([...many(24 * 9), ...funded], { burns: funded });
    expect(p.waves.map((w) => w.length)).toEqual([8, 5, 1]);
    expect(p.waves.every((w) => new Set(w.map((t) => t.purpose)).size === 1)).toBe(true);
  });
});

describe('fees and net amounts', () => {
  it('every planned limit keeps room for a wallet\'s assertions beside what our own instructions are allowed', () => {
    const funded = many(2, () => ({ amount: 4n }), 300);
    const p = plan([...many(3), account(9, { feeMint: 1 }), ...funded], { burns: funded });
    const own = (t: PlannedTransaction) => 450 + t.plan.closes.reduce((n, c) => n + (c.program === 'token' ? 300 : 4_000), 0) + t.plan.burns.length * 500 + (t.plan.harvests ?? []).reduce((n, h) => n + 3_000 + 1_500 * h.sources.length, 0);
    expect(WALLET_GUARD_UNITS).toBeGreaterThanOrEqual(2 * 8_184); // twice the three assertions measured
    expect(all(p).map((t) => t.computeUnitLimit - own(t))).toEqual(all(p).map(() => WALLET_GUARD_UNITS));
  });

  it('uses the estimate under the cap, the cap above it (and says so), and nothing without an estimate', () => {
    expect(priorityPrice(1_234.2, 10_000)).toEqual({ microLamportsPerUnit: 1_235n, slower: false });
    // A wallet may raise 10,000 units to 24,380 (+14,380, the one raise reported), so the cap is held there and not at 10,000.
    expect(priorityPrice(2_050_861, 10_000)).toEqual({ microLamportsPerUnit: 2_050_861n, slower: false });
    expect(priorityPrice(2_050_862, 10_000)).toEqual({ microLamportsPerUnit: 2_050_861n, slower: true });
    for (const none of [null, Number.NaN, -1]) expect(priorityPrice(none, 10_000)).toEqual({ microLamportsPerUnit: 0n, slower: true });

    const capped = plan(many(30), { estimate: 1e12 });
    expect(capped.closes.every((t) => t.slower && t.maxFeeLamports - 5_000n <= 50_000n && t.maxFeeLamports - 5_000n > 49_000n && t.feeLamports < t.maxFeeLamports)).toBe(true);
    expect(capped.notices).toEqual([expect.stringMatching(/may take longer to land: the network is asking for a higher priority fee/)]);
    expect(plan(many(2), { estimate: null }).notices).toEqual([expect.stringMatching(/could not be estimated.*may take longer/)]);
    expect(plan(many(2)).notices).toEqual([]);
    all(capped).forEach(holds);
  });

  it('leaves room for a raised limit: the same ratio or the same difference as reported, whichever is more', () => {
    expect([raisedUnitLimit(20_000), raisedUnitLimit(5_000), raisedUnitLimit(100_000), raisedUnitLimit(1_000_000)]).toEqual([34_380, 19_380, 171_900, 1_400_000]);
  });

  it('totals are the sums, and rent is the lamports of the accounts closed', () => {
    const accounts = many(30, (i) => ({ lamports: lamportsOf(i) }));
    const p = plan(accounts);
    const rent = accounts.reduce((n, a) => n + (a.lamports as bigint), 0n);
    expect(p.totals).toEqual({ transactions: 2, accounts: 30, rentLamports: rent, feeLamports: p.closes.reduce((n, t) => n + t.feeLamports, 0n), netLamports: rent - p.totals.feeLamports });
  });

  function lamportsOf(i: number) {
    return BigInt(1_500_000 + (i % 5) * 100_000);
  }

  it('does not plan a transaction that would cost more than it returns, and says which accounts', () => {
    const poor = many(3, () => ({ lamports: 1_000n }));
    const p = plan(poor, { estimate: 1e12 });
    expect(all(p)).toEqual([]);
    expect(p.excluded.map((e) => e.reason)).toEqual(['costs-more-than-it-returns', 'costs-more-than-it-returns', 'costs-more-than-it-returns']);
    // In one transaction with a rich account they pay their way.
    expect(plan([...poor, account(50)]).totals.accounts).toBe(4);
  });
});

describe('what is left out, and planning again', () => {
  it('leaves out the blocked, the kept and the unapproved; an approval for another balance is none', () => {
    const frozen = account(1, { amount: 5n, frozen: true });
    const collectible = account(2, { amount: 1n, decimals: 0 });
    const unapproved = account(3, { amount: 5n });
    const moved = account(4, { amount: 5n });
    const p = planBatches({ reading: reading([frozen, collectible, unapproved, moved, account(5)]), nowMs: 0, burns: [consent(createGateApproved({ ...approve(moved).approval, rawAmount: 4n as NonNullable<TokenAccount['amount']> }))], priorityEstimate: 0 });
    expect(Object.fromEntries(p.excluded.map((e) => [e.account, e.reason]))).toEqual({ [frozen.address]: 'blocked', [collectible.address]: 'kept', [unapproved.address]: 'burn-not-approved', [moved.address]: 'burn-not-approved' });
    expect([p.totals.accounts, p.burns.length]).toEqual([1, 0]);
  });

  it('plans nothing for a wallet this app cannot sign for; a never-funded one is planned (the gate says what SOL it needs)', () => {
    const owned = planBatches({ reading: reading(many(2), { ownerKind: 'program-owned' }), priorityEstimate: 0 });
    expect([owned.totals.transactions, owned.excluded.map((e) => e.reason), owned.notices]).toEqual([0, ['wallet-not-signable', 'wallet-not-signable'], []]);
    expect(planBatches({ reading: reading(many(2), { ownerKind: 'unfunded' }), priorityEstimate: 0 }).totals.transactions).toBe(1);
  });

  it('plans around the accounts it is told to leave out', () => {
    const accounts = many(3);
    const p = planBatches({ reading: reading(accounts), priorityEstimate: 0, leaveOut: new Set([accounts[1]?.address as string]) });
    expect([p.totals.accounts, p.excluded]).toEqual([2, [{ account: accounts[1]?.address, reason: 'failed-simulation' }]]);
  });

  it('after part of a run, a new read plans only what is left (approvals of closed accounts are ignored)', () => {
    const empties = many(40);
    const funded = many(3, () => ({ amount: 5n }), 100);
    const first = plan([...empties, ...funded], { burns: funded });
    const done = new Set([...(first.closes[0]?.accounts ?? []), ...(first.burns[0]?.accounts ?? [])].map((a) => a.address));
    const second = plan([...empties, ...funded].filter((a) => !done.has(a.address)), { burns: funded });
    expect(all(second).flatMap((t) => t.accounts.map((a) => a.address)).sort()).toEqual(first.closes.slice(1).flatMap((t) => t.accounts.map((a) => a.address)).sort());
    all(second).forEach(holds);
  });
});

describe('every planned transaction, for any wallet', () => {
  const spec = fc.record(
    {
      program: fc.constantFrom<TokenProgramKind>('token', 'token-2022'),
      amount: fc.constantFrom(0n, 0n, 7n),
      feeMint: fc.integer({ min: 0, max: 6 }),
      frozen: fc.boolean(),
      lamports: fc.bigInt({ min: 1n, max: 50_000_000n }),
    },
    { requiredKeys: ['amount'] },
  );

  // A hundred wallets of up to 70 accounts assemble thousands of transactions: a few seconds, more on a loaded machine.
  it('is within every limit and passes verifyClosePlan; no account twice, none forgotten', { timeout: 30_000 }, () => {
    fc.assert(
      fc.property(fc.array(spec, { maxLength: 70 }), fc.option(fc.double({ min: 0, max: 1e12, noNaN: true }), { nil: null }), (specs, estimate) => {
        const accounts = specs.map((s, i) => account(i, s));
        const burns = accounts.filter((a) => analyzeAccount(a).closability.kind === 'burn-close');
        const p = plan(accounts, { burns, estimate });
        all(p).forEach(holds);
        const planned = all(p).flatMap((t) => t.accounts.map((a) => a.address));
        expect(new Set(planned).size).toBe(planned.length);
        expect([...planned, ...p.excluded.map((e) => e.account)].sort()).toEqual(accounts.map((a) => a.address).sort());
        expect(p.excluded.filter((e) => e.reason === 'burn-not-approved')).toEqual([]);
      }),
    );
  });
});

describe('the check of a plan (client)', () => {
  interface Behaviour {
    readonly used?: (limit: number) => number;
    readonly err?: (limit: number) => unknown;
    readonly shortBy?: bigint;
  }
  function rpcFor(b: Behaviour = {}) {
    const limits: number[] = [];
    const rpc: RpcCall = async (body) => {
      if (body['method'] === 'getMultipleAccounts') return { value: (body['addresses'] as string[]).map((a) => wire(a)) };
      const tx = decodeTransaction(fromBase64(String(body['transaction'])));
      const limit = Number(computeBudgetOf(tx).limit);
      limits.push(limit);
      const err = b.err?.(limit) ?? null;
      return { value: { err, logs: [], unitsConsumed: b.used?.(limit) ?? 1_000, accounts: err === null ? after(tx, body['accounts'] as string[], b.shortBy) : null } };
    };
    return { rpc, limits };
  }
  const small = () => plan(many(3));

  it('passes a transaction the chain would run as planned, with one simulation each', async () => {
    const funded = many(2, () => ({ amount: 4n }), 100);
    const p = plan([...many(30), ...funded], { burns: funded });
    const { rpc, limits } = rpcFor();
    const checked = await checkPlan(p, { rpc });
    expect(checked.map((c) => [c.failure, c.limitRaised])).toEqual([[null, false], [null, false], [null, false]]);
    expect(limits).toHaveLength(3);
  });

  it('raises a limit that leaves no room, or that runs out, to 1.2 x the measured units and the guard room', async () => {
    const planned = small().closes[0]?.computeUnitLimit as number;
    for (const behaviour of [{ used: () => planned }, { used: () => planned, err: (limit: number) => (limit <= planned ? { InstructionError: [3, 'ComputationalBudgetExceeded'] } : null) }]) {
      const { rpc, limits } = rpcFor(behaviour);
      const [checked] = await checkPlan(small(), { rpc });
      const raised = Math.ceil(planned * 1.2) + WALLET_GUARD_UNITS;
      expect([checked?.failure, checked?.limitRaised, checked?.transaction.computeUnitLimit]).toEqual([null, true, raised]);
      expect(limits).toEqual([planned, BATCH.maxSwapComputeUnits, raised]);
    }
  });

  it('reports a refusal and an unexpected effect, and does nothing about them', async () => {
    const refused = await checkPlan(small(), rpcFor({ err: () => ({ InstructionError: [3, { Custom: 17 }] }) }));
    expect(refused[0]?.failure).toEqual({ kind: 'simulation', detail: '{"InstructionError":[3,{"Custom":17}]}', programError: { InstructionError: [3, { Custom: 17 }] } });
    const short = await checkPlan(small(), rpcFor({ shortBy: 1n }));
    expect(short[0]?.failure).toEqual({ kind: 'verification', detail: 'returned_lamports_mismatch' });
  });

  it('takes the estimate from the route, and does without it when the route cannot give one', async () => {
    expect(await priorityEstimate(async () => ({ priorityFeeEstimate: 1500.5 }), [USER])).toBe(1500.5);
    expect(await priorityEstimate(async () => ({}), [USER])).toBeNull();
    expect(
      await priorityEstimate(async () => {
        throw new ReadError('api_error', 'upstream_unavailable');
      }, [USER]),
    ).toBeNull();
  });
});
