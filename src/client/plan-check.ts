// R1.4, browser side: the priority estimate a plan is built with, and the check of a built plan. Every account the plan can write is
// read fresh, every transaction is simulated through our `/api/rpc` and judged by `verifyClosePlan`. A compute-unit limit that does
// not leave 1.2 x the units used is measured and raised once. A failure is reported and nothing is done about it: mapping it to
// accounts and planning again is the simulation gate's (simulation-gate.ts, R1.5). Nothing is signed or sent.
import * as z from 'zod/mini';

import { withComputeUnitLimit, type BatchPlan, type PlannedTransaction } from '@core/batch-planner';
import { PLACEHOLDER_BLOCKHASH } from '@core/close-transaction';
import { API, BATCH, WALLET_GUARD_UNITS } from '@core/constants';
import { tryParseU64 } from '@core/money';
import { accountStateFromRaw, assembleV0, base58Of32Bytes, clientTerms, decodeTransaction, fromBase64, verifyClosePlan, writableAccountsOf, type StateMap } from '@core/solana';

import { ReadError, type RpcCall } from './account-reader';

const wireAccount = z.object({ lamports: z.nullable(z.string()), owner: z.string(), data: z.tuple([z.string(), z.literal('base64')]) });
const accountsAnswer = z.object({ value: z.array(z.nullable(wireAccount)) });
const simulationAnswer = z.object({
  value: z.object({
    err: z.unknown(),
    logs: z.optional(z.nullable(z.array(z.string()))),
    unitsConsumed: z.optional(z.number()),
    accounts: z.optional(z.nullable(z.array(z.nullable(wireAccount)))),
  }),
});
const estimateAnswer = z.object({ priorityFeeEstimate: z.number() });

/** The network's price per compute unit in micro-lamports for these accounts, or null: a plan can be made without it. */
export async function priorityEstimate(rpc: RpcCall, accountKeys: readonly string[]): Promise<number | null> {
  try {
    const answer = z.safeParse(estimateAnswer, await rpc({ method: 'getPriorityFeeEstimate', accountKeys: accountKeys.slice(0, 20) }));
    return answer.success ? answer.data.priorityFeeEstimate : null;
  } catch (error) {
    if (error instanceof ReadError) return null;
    throw error;
  }
}

export interface CheckedTransaction {
  /** As checked: with a raised limit if the planned one was too tight. */
  readonly transaction: PlannedTransaction;
  readonly unitsUsed: number | null;
  readonly limitRaised: boolean;
  /** `simulation`: the chain would refuse it. `verification`: it would do something else than planned. `compute-limit`: no 1.2 x headroom. */
  readonly failure: null | { readonly kind: 'simulation' | 'verification' | 'compute-limit'; readonly detail: string; readonly programError?: unknown };
  /** The wallet's lamports in the simulated post-state; null when the simulation failed. */
  readonly walletAfter: bigint | null;
}

type WireAccount = z.infer<typeof wireAccount>;
/** Accounts as read just before simulating, by address; null for one that does not exist. */
export type Rows = ReadonlyMap<string, WireAccount | null>;

export async function readRows(rpc: RpcCall, addresses: readonly string[]): Promise<Rows> {
  const rows = new Map<string, WireAccount | null>();
  for (let i = 0; i < addresses.length; i += API.maxMultipleAccounts) {
    const chunk = addresses.slice(i, i + API.maxMultipleAccounts);
    const answer = z.safeParse(accountsAnswer, await rpc({ method: 'getMultipleAccounts', addresses: chunk }));
    if (!answer.success || answer.data.value.length !== chunk.length) throw new ReadError('bad_answer');
    chunk.forEach((address, n) => rows.set(address, answer.data.value[n] ?? null));
  }
  return rows;
}

/** Every account these transactions can write. */
export const writableOf = (transactions: readonly PlannedTransaction[]): string[] => [
  ...new Set(transactions.flatMap((t) => [t.user, ...t.plan.closes.map((c) => c.account), ...t.plan.burns.map((b) => b.mint as string), ...(t.plan.harvests ?? []).map((h) => h.mint)])),
];

function stateMap(addresses: readonly string[], rows: Rows): StateMap {
  return new Map(
    addresses.map((address) => {
      const row = rows.get(address);
      const lamports = row?.lamports == null ? undefined : tryParseU64(row.lamports);
      return [address, row && lamports !== undefined ? accountStateFromRaw({ address, lamports, owner: row.owner, data: fromBase64(row.data[0]), decodeAddress: base58Of32Bytes }) : null];
    }),
  );
}

const assemble = (t: PlannedTransaction) => assembleV0({ feePayer: t.user, blockhash: PLACEHOLDER_BLOCKHASH, lastValidBlockHeight: 0n, instructions: t.instructions });

async function simulate(rpc: RpcCall, t: PlannedTransaction) {
  const assembled = assemble(t);
  const tx = decodeTransaction(assembled.bytes);
  const addresses = writableAccountsOf(tx);
  const answer = z.safeParse(simulationAnswer, await rpc({ method: 'simulateTransaction', transaction: assembled.base64, accounts: addresses }));
  if (!answer.success) throw new ReadError('bad_answer');
  const { err, logs, unitsConsumed, accounts } = answer.data.value;
  const outOfUnits = JSON.stringify(err ?? null).includes('ComputationalBudgetExceeded') || (logs ?? []).some((l) => l.includes('exceeded CUs meter'));
  return { tx, addresses, err: err ?? null, outOfUnits, used: unitsConsumed ?? null, post: accounts ?? null };
}

/** What a limit must be for these units: 6/5 of them (SPEC 9 (5)) and the room kept for a wallet's assertions. */
const withHeadroom = (used: number): number => Math.min(Math.ceil((used * BATCH.computeLimitRatio.numerator) / BATCH.computeLimitRatio.denominator) + WALLET_GUARD_UNITS, BATCH.maxSwapComputeUnits);
const hasHeadroom = (used: number, limit: number): boolean => limit >= withHeadroom(used);

/** Simulates one planned transaction against `rows` read just before, and judges it. */
export async function checkTransaction(rpc: RpcCall, planned: PlannedTransaction, estimate: number | null, rows: Rows): Promise<CheckedTransaction> {
  let transaction = planned;
  let sim = await simulate(rpc, transaction);
  let limitRaised = false;
  if (sim.outOfUnits || (sim.err === null && sim.used !== null && !hasHeadroom(sim.used, transaction.computeUnitLimit))) {
    const measured = await simulate(rpc, withComputeUnitLimit(planned, BATCH.maxSwapComputeUnits, estimate));
    if (measured.err === null && measured.used !== null) {
      transaction = withComputeUnitLimit(planned, withHeadroom(measured.used), estimate);
      sim = await simulate(rpc, transaction);
      limitRaised = true;
    } else sim = measured;
  }
  const walletRow = sim.post?.[sim.addresses.indexOf(transaction.user)];
  const walletAfter = sim.err === null && walletRow?.lamports != null ? (tryParseU64(walletRow.lamports) ?? null) : null;
  const result = (failure: CheckedTransaction['failure']): CheckedTransaction => ({ transaction, unitsUsed: sim.used, limitRaised, failure, walletAfter });
  if (sim.err !== null) return result({ kind: 'simulation', detail: JSON.stringify(sim.err), programError: sim.err });
  if (sim.used === null || !hasHeadroom(sim.used, transaction.computeUnitLimit)) return result({ kind: 'compute-limit', detail: `${sim.used ?? 'unknown'} units used of ${transaction.computeUnitLimit}` });
  const post = new Map(sim.addresses.map((address, i) => [address, sim.post?.[i] ?? null]));
  const verdict = verifyClosePlan(sim.tx, transaction.purpose, clientTerms(transaction.plan), stateMap(sim.addresses, rows), stateMap(sim.addresses, post), { maxBytes: BATCH.planningLimitBytes });
  return result(verdict.ok ? null : { kind: 'verification', detail: verdict.violations.map((v) => v.code).join(',') });
}

/** Simulates and verifies every transaction of a plan, one after another, in the plan's order. Throws ReadError if the RPC fails. */
export async function checkPlan(plan: BatchPlan, deps: { readonly rpc: RpcCall }): Promise<CheckedTransaction[]> {
  const all = [...plan.closes, ...plan.burns];
  const rows = await readRows(deps.rpc, writableOf(all));
  const checked: CheckedTransaction[] = [];
  for (const t of all) checked.push(await checkTransaction(deps.rpc, t, plan.priorityEstimate, rows));
  return checked;
}
