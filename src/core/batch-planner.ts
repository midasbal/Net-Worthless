// R1.4: the batch planner (planning/R14_DESIGN.md). Pure: from a fresh wallet reading, the approved burns and the network's priority
// estimate to the fewest transactions within the caps, closes and burn+closes apart, richest first. Every transaction stands alone;
// nothing is kept between runs, so a resumed plan is simply a plan from a new reading. Nothing here simulates, signs or sends.
// `planBatchesInSteps` is the same work with pauses, for the browser (R1.5 carry-over).
import type { Address } from './address';
import { analyzeAccount } from './closability';
import { closeTransaction, CloseTransactionError, computeBudgetInstructions, PLACEHOLDER_BLOCKHASH, type CloseTransaction } from './close-transaction';
import { API, BATCH, COMPUTE_UNIT_ALLOWANCE, PRIORITY_FEE_CAP_LAMPORTS, WALLET_GUARD_UNITS, WALLET_LIMIT_RAISE } from './constants';
import type { EpochMs, TokenAccount } from './domain';
import { madeByConsent, usableConsent, type ConsentedBurn } from './consent';
import { assembleV0, decodeTransaction, feeLamportsOf, priorityFeeLamports, type ClosePlan, type InstructionSpec } from './solana';
import { runPausing, runToEnd } from './steps';
import type { WalletReading } from './wallet-reading';
import { PLAN_NOTICE } from './copy/run';

export interface PlannedTransaction {
  readonly purpose: 'close' | 'burn-close';
  readonly user: string;
  /** In address order. */
  readonly accounts: readonly TokenAccount[];
  /** The three compute-budget instructions, then burns, harvests and closes. */
  readonly instructions: readonly InstructionSpec[];
  /** What `verifyClosePlan` checks the transaction against. */
  readonly plan: ClosePlan;
  readonly size: number;
  readonly computeUnitLimit: number;
  readonly microLamportsPerUnit: bigint;
  /** The signature fee and the priority fee. */
  readonly feeLamports: bigint;
  /** The fee if a wallet raises the compute-unit limit as far as `raisedUnitLimit` before signing: what the funds rule reserves. */
  readonly maxFeeLamports: bigint;
  /** The lamports of the accounts it closes. */
  readonly rentLamports: bigint;
  readonly netLamports: bigint;
  /** The priority price is under what the network asks: it may land more slowly. */
  readonly slower: boolean;
}

export type ExclusionReason = 'blocked' | 'kept' | 'burn-not-approved' | 'costs-more-than-it-returns' | 'wallet-not-signable' | 'failed-simulation' | 'not-offered';

export interface BatchPlan {
  readonly closes: readonly PlannedTransaction[];
  readonly burns: readonly PlannedTransaction[];
  /** The same transactions in signing order, each wave against one blockhash; a wave never mixes closes and burns. */
  readonly waves: readonly (readonly PlannedTransaction[])[];
  readonly excluded: readonly { readonly account: Address; readonly reason: ExclusionReason }[];
  readonly totals: { readonly transactions: number; readonly accounts: number; readonly rentLamports: bigint; readonly feeLamports: bigint; readonly netLamports: bigint };
  /** Plain sentences for the user (provisional copy). */
  readonly notices: readonly string[];
  /** The network's price in micro-lamports per compute unit, as given; null when it could not be had. */
  readonly priorityEstimate: number | null;
  /** The read this plan was derived from. */
  readonly derivedAt: EpochMs;
}

/**
 * The highest limit a wallet is expected to leave on a transaction we built with `units`. A guard's cost is added, but the one
 * report gives a single before and after, so both the same ratio and the same difference are allowed for.
 */
export function raisedUnitLimit(units: number): number {
  const { from, to } = WALLET_LIMIT_RAISE;
  return Math.min(Math.max(Math.ceil((units * to) / from), units + (to - from)), BATCH.maxSwapComputeUnits);
}

/**
 * The price to set: the network's estimate, but never so high that the priority fee could pass the cap, even after a wallet has
 * raised the limit (rounded down to stay under it).
 */
export function priorityPrice(estimate: number | null, units: number): { readonly microLamportsPerUnit: bigint; readonly slower: boolean } {
  if (estimate === null || !Number.isFinite(estimate) || estimate < 0) return { microLamportsPerUnit: 0n, slower: true };
  const cap = (BigInt(PRIORITY_FEE_CAP_LAMPORTS.closeOrBurn) * 1_000_000n) / BigInt(raisedUnitLimit(units));
  const asked = BigInt(Math.ceil(estimate));
  return asked > cap ? { microLamportsPerUnit: cap, slower: true } : { microLamportsPerUnit: asked, slower: false };
}

function allowance(plan: ClosePlan): number {
  const u = COMPUTE_UNIT_ALLOWANCE;
  const total =
    WALLET_GUARD_UNITS +
    3 * u.computeBudgetInstruction +
    plan.closes.reduce((n, c) => n + u.close[c.program], 0) +
    plan.burns.reduce((n, b) => n + u.burn[b.program], 0) +
    (plan.harvests ?? []).reduce((n, h) => n + u.harvestBase + u.harvestPerSource * h.sources.length, 0);
  return Math.min(total, BATCH.maxSwapComputeUnits);
}

function finish(user: string, purpose: 'close' | 'burn-close', accounts: readonly TokenAccount[], plan: ClosePlan, parts: readonly InstructionSpec[], units: number, estimate: number | null): PlannedTransaction {
  const { microLamportsPerUnit, slower } = priorityPrice(estimate, units);
  const instructions = [...computeBudgetInstructions(units, microLamportsPerUnit), ...parts];
  const assembled = assembleV0({ feePayer: user, blockhash: PLACEHOLDER_BLOCKHASH, lastValidBlockHeight: 0n, instructions });
  const feeLamports = feeLamportsOf(decodeTransaction(assembled.bytes)); // the same reading of the fee as the delta check's
  const rentLamports = accounts.reduce((n, a) => n + (a.lamports ?? 0n), 0n);
  const maxFeeLamports = feeLamports + priorityFeeLamports(microLamportsPerUnit, BigInt(raisedUnitLimit(units))) - priorityFeeLamports(microLamportsPerUnit, BigInt(units));
  return { purpose, user, accounts, instructions, plan, size: assembled.size, computeUnitLimit: units, microLamportsPerUnit, feeLamports, maxFeeLamports, rentLamports, netLamports: rentLamports - feeLamports, slower };
}

/** The same transaction with another compute-unit limit (its price follows the cap again). */
export function withComputeUnitLimit(t: PlannedTransaction, units: number, estimate: number | null): PlannedTransaction {
  return finish(t.user, t.purpose, t.accounts, t.plan, t.instructions.slice(computeBudgetInstructions(0, 0n).length), units, estimate);
}

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const richestFirst = (a: TokenAccount, b: TokenAccount): number => ((a.lamports ?? 0n) === (b.lamports ?? 0n) ? byText(a.address, b.address) : (a.lamports ?? 0n) > (b.lamports ?? 0n) ? -1 : 1);

/** The transaction of this group if it is one: within the count caps, the byte limit and what the simulate route can report on. */
function transactionOf(user: string, group: readonly TokenAccount[], burns: ReadonlyMap<string, ConsentedBurn>, nowMs: number): CloseTransaction | null {
  const approvals = group.flatMap((a) => burns.get(a.address) ?? []);
  try {
    const t = closeTransaction(user, group, approvals, nowMs);
    const mints = new Set([...t.plan.burns.map((b) => b.mint as string), ...(t.plan.harvests ?? []).map((h) => h.mint)]);
    return 1 + group.length + mints.size > API.maxSimulationAccounts ? null : t;
  } catch (error) {
    if (error instanceof CloseTransactionError && (error.code === 'too-large' || error.code === 'too-many')) return null;
    throw error;
  }
}

/** Accounts planned into finished transactions, of the accounts to plan. */
export interface PlanProgress {
  readonly done: number;
  readonly total: number;
}

/** How many accounts are looked at between two places where the page may be given a turn. */
const ACCOUNTS_PER_STEP = 500;

/**
 * First-fit decreasing: accounts that share a fee mint go in together (one harvest), then single accounts, richest first. A
 * transaction is assembled to measure it, which is the dear part, so singles are offered to each one as a whole run and backed off
 * only when the bytes say no, and a transaction that refused a fee group is not asked again for one as large.
 *
 * A generator: it gives `null` wherever the work may be interrupted, and a group of accounts once nothing more will join it.
 */
function* pack(user: string, accounts: readonly TokenAccount[], burns: ReadonlyMap<string, ConsentedBurn>, nowMs: number): Generator<TokenAccount[] | null, void, void> {
  const feeGroups = new Map<string, TokenAccount[]>();
  const singles: TokenAccount[] = [];
  for (const [n, account] of [...accounts].sort(richestFirst).entries()) {
    if (n % ACCOUNTS_PER_STEP === 0) yield null;
    const { closability } = analyzeAccount(account);
    if ((closability.kind === 'close' || closability.kind === 'burn-close') && closability.harvest && account.mint !== null) feeGroups.set(account.mint, [...(feeGroups.get(account.mint) ?? []), account]);
    else singles.push(account);
  }
  const cap = burns.size > 0 ? BATCH.maxBurnClosePairsPerTransaction : BATCH.maxClosesPerTransaction;
  function* fits(group: readonly TokenAccount[]): Generator<null, boolean, void> {
    const ok = group.length <= cap && transactionOf(user, group, burns, nowMs) !== null;
    yield null;
    return ok;
  }
  const bins: { accounts: TokenAccount[]; refused: number }[] = [];

  const groups = [...feeGroups].sort(([m, a], [n, b]) => b.length - a.length || byText(m, n)).map(([, group]) => group);
  for (let i = 0; i < groups.length; i += 1) {
    const group = groups[i] as TokenAccount[];
    let home: (typeof bins)[number] | undefined;
    for (const bin of bins) {
      if (group.length >= bin.refused || bin.accounts.length + group.length > cap) continue;
      if (yield* fits([...bin.accounts, ...group])) {
        home = bin;
        break;
      }
      bin.refused = group.length;
    }
    if (home) {
      home.accounts.push(...group);
      continue;
    }
    let take = Math.min(group.length, cap);
    while (take > 1 && !(yield* fits(group.slice(0, take)))) take -= 1;
    bins.push({ accounts: group.slice(0, take), refused: Number.POSITIVE_INFINITY });
    if (take < group.length) groups.splice(i + 1, 0, group.slice(take)); // a fee group too big for one transaction
  }

  let next = 0;
  let b = 0;
  // How many accounts the last transaction came to hold. The next almost always holds the same, so that is tried first and then
  // one more or fewer: the byte limit binds well before the count, and counting down from 24 assembled many that never fit.
  let usual: number = cap;
  for (; next < singles.length; b += 1) {
    const bin = bins[b] ?? (bins[bins.push({ accounts: [], refused: 0 }) - 1] as (typeof bins)[number]);
    const room = Math.min(cap - bin.accounts.length, singles.length - next);
    const offered = (n: number) => [...bin.accounts, ...singles.slice(next, next + n)];
    let take = Math.max(0, Math.min(room, usual - bin.accounts.length));
    if (take === 0 || (yield* fits(offered(take)))) {
      while (take < room && (yield* fits(offered(take + 1)))) take += 1;
    } else {
      do take -= 1;
      while (take > 0 && !(yield* fits(offered(take))));
    }
    bin.accounts.push(...singles.slice(next, next + take));
    next += take;
    usual = bin.accounts.length;
    yield bin.accounts;
  }
  for (const bin of bins.slice(b)) yield bin.accounts; // fee transactions the singles never reached
}

const chunks = <T>(list: readonly T[], size: number): T[][] => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

export interface PlanInput {
  readonly reading: WalletReading;
  readonly burns?: readonly ConsentedBurn[];
  /** Now (epoch ms), against which approvals are judged. Without it every approval is stale and nothing is burned. */
  readonly nowMs?: number;
  readonly priorityEstimate: number | null;
  /** Accounts the simulation gate found failing in this run (R1.5): planned around, not into. */
  readonly leaveOut?: ReadonlySet<string>;
  /** When given, no account outside it is planned: what the caller offers, or what the user agreed to (R4.1). */
  readonly only?: ReadonlySet<string>;
}

function* planSteps(input: PlanInput): Generator<PlanProgress, BatchPlan, void> {
  const { reading, priorityEstimate } = input;
  const user = reading.owner;
  const nowMs = input.nowMs ?? Number.POSITIVE_INFINITY;
  const approvals = new Map((input.burns ?? []).filter(madeByConsent).map((b) => [b.approval.account as string, b]));
  const excluded: { account: Address; reason: ExclusionReason }[] = [];
  const toClose: TokenAccount[] = [];
  const toBurn: TokenAccount[] = [];
  const approved = new Map<string, ConsentedBurn>();
  for (const [n, account] of reading.accounts.entries()) {
    if (n % ACCOUNTS_PER_STEP === 0) yield { done: 0, total: reading.accounts.length };
    const { closability } = analyzeAccount(account);
    const out = (reason: ExclusionReason) => excluded.push({ account: account.address, reason });
    // A never-funded wallet is planned like any other: whether it can pay the fee is the gate's question (R1.5).
    if (reading.ownerKind === 'program-owned') out('wallet-not-signable');
    else if (input.only && !input.only.has(account.address)) out('not-offered');
    else if (input.leaveOut?.has(account.address)) out('failed-simulation');
    else if (closability.kind === 'close') toClose.push(account);
    else if (closability.kind === 'burn-close') {
      const consented = approvals.get(account.address);
      const burn = consented?.approval;
      // An approval is for one balance of one account: if either moved, it is not an approval any more.
      if (consented && burn && usableConsent(consented, nowMs) && burn.mint === account.mint && burn.rawAmount === account.amount && burn.decimals === account.decimals && burn.program === account.program) {
        toBurn.push(account);
        approved.set(account.address, consented);
      } else out('burn-not-approved');
    } else out(closability.kind === 'blocked' ? 'blocked' : 'kept');
  }

  const total = toClose.length + toBurn.length;
  let done = 0;
  function* build(purpose: 'close' | 'burn-close', accounts: readonly TokenAccount[], burns: ReadonlyMap<string, ConsentedBurn>): Generator<PlanProgress, PlannedTransaction[], void> {
    const built: PlannedTransaction[] = [];
    for (const group of pack(user, accounts, burns, nowMs)) {
      if (group !== null) {
        const ordered = [...group].sort((a, b) => byText(a.address, b.address));
        const t = transactionOf(user, ordered, burns, nowMs) as CloseTransaction; // the same accounts that fitted, in another order
        const planned = finish(user, purpose, ordered, t.plan, t.instructions, allowance(t.plan), priorityEstimate);
        if (planned.netLamports > 0n) built.push(planned);
        else for (const a of planned.accounts) excluded.push({ account: a.address, reason: 'costs-more-than-it-returns' });
        done += ordered.length;
      }
      yield { done, total };
    }
    return built.sort((a, b) => (a.netLamports === b.netLamports ? byText(a.accounts[0]?.address ?? '', b.accounts[0]?.address ?? '') : a.netLamports > b.netLamports ? -1 : 1));
  }

  const closes = yield* build('close', toClose, new Map());
  const burns = yield* build('burn-close', toBurn, approved);
  const all = [...closes, ...burns];
  const sum = (of: (t: PlannedTransaction) => bigint) => all.reduce((n, t) => n + of(t), 0n);
  const notices = all.some((t) => t.slower) ? [priorityEstimate === null ? PLAN_NOTICE.noEstimate : PLAN_NOTICE.slower] : [];
  return {
    closes,
    burns,
    waves: [...chunks(closes, BATCH.maxTransactionsPerWave), ...chunks(burns, BATCH.maxTransactionsPerWave)],
    excluded: excluded.sort((a, b) => byText(a.account, b.account)),
    totals: { transactions: all.length, accounts: all.reduce((n, t) => n + t.accounts.length, 0), rentLamports: sum((t) => t.rentLamports), feeLamports: sum((t) => t.feeLamports), netLamports: sum((t) => t.netLamports) },
    notices,
    priorityEstimate,
    derivedAt: reading.readAt,
  };
}

export const planBatches = (input: PlanInput): BatchPlan => runToEnd(planSteps(input));

/**
 * The same plan, made in steps so that a large wallet never freezes the page: `pause` is awaited between steps (a turn for the
 * browser, injected), and `onProgress` is told each time more accounts are in finished transactions.
 */
export function planBatchesInSteps(input: PlanInput, host: { readonly pause: () => Promise<void>; readonly onProgress?: (progress: PlanProgress) => void }): Promise<BatchPlan> {
  let reported = -1;
  return runPausing(planSteps(input), host.pause, (progress) => {
    if (progress.done === reported) return;
    reported = progress.done;
    host.onProgress?.(progress);
  });
}
