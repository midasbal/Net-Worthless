// R1.4: the batch planner (planning/R14_DESIGN.md). Pure: from a fresh wallet reading, the approved burns and the network's priority
// estimate to the fewest transactions within the caps, closes and burn+closes apart, richest first. Every transaction stands alone;
// nothing is kept between runs, so a resumed plan is simply a plan from a new reading. Nothing here simulates, signs or sends.
import type { Address } from './address';
import { analyzeAccount } from './closability';
import { closeTransaction, CloseTransactionError, computeBudgetInstructions, PLACEHOLDER_BLOCKHASH, type CloseTransaction } from './close-transaction';
import { API, BATCH, COMPUTE_UNIT_ALLOWANCE, PRIORITY_FEE_CAP_LAMPORTS } from './constants';
import type { EpochMs, TokenAccount } from './domain';
import type { GateApproved } from './gate';
import { assembleV0, decodeTransaction, feeLamportsOf, type ClosePlan, type InstructionSpec } from './solana';
import type { WalletReading } from './wallet-reading';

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
  /** The lamports of the accounts it closes. */
  readonly rentLamports: bigint;
  readonly netLamports: bigint;
  /** The priority price is under what the network asks: it may land more slowly. */
  readonly slower: boolean;
}

export type ExclusionReason = 'blocked' | 'kept' | 'burn-not-approved' | 'costs-more-than-it-returns' | 'wallet-not-signable' | 'wallet-has-no-sol';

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

const SLOWER_NOTICE = 'Some transactions may take longer to land: the network is asking for a higher priority fee than this app pays.';
const NO_ESTIMATE_NOTICE = 'The priority fee could not be estimated, so none is added; transactions may take longer to land.';
const NO_SOL_NOTICE = 'This wallet has no SOL to pay the network fee. Add a little SOL, then read it again.';

/** The price to set: the network's estimate, but never so high that the priority fee passes the cap (rounded down to stay under it). */
export function priorityPrice(estimate: number | null, units: number): { readonly microLamportsPerUnit: bigint; readonly slower: boolean } {
  if (estimate === null || !Number.isFinite(estimate) || estimate < 0) return { microLamportsPerUnit: 0n, slower: true };
  const cap = (BigInt(PRIORITY_FEE_CAP_LAMPORTS.closeOrBurn) * 1_000_000n) / BigInt(units);
  const asked = BigInt(Math.ceil(estimate));
  return asked > cap ? { microLamportsPerUnit: cap, slower: true } : { microLamportsPerUnit: asked, slower: false };
}

function allowance(plan: ClosePlan): number {
  const u = COMPUTE_UNIT_ALLOWANCE;
  const total =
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
  return { purpose, user, accounts, instructions, plan, size: assembled.size, computeUnitLimit: units, microLamportsPerUnit, feeLamports, rentLamports, netLamports: rentLamports - feeLamports, slower };
}

/** The same transaction with another compute-unit limit (its price follows the cap again). */
export function withComputeUnitLimit(t: PlannedTransaction, units: number, estimate: number | null): PlannedTransaction {
  return finish(t.user, t.purpose, t.accounts, t.plan, t.instructions.slice(computeBudgetInstructions(0, 0n).length), units, estimate);
}

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const richestFirst = (a: TokenAccount, b: TokenAccount): number => ((a.lamports ?? 0n) === (b.lamports ?? 0n) ? byText(a.address, b.address) : (a.lamports ?? 0n) > (b.lamports ?? 0n) ? -1 : 1);

/** The transaction of this group if it is one: within the count caps, the byte limit and what the simulate route can report on. */
function transactionOf(user: string, group: readonly TokenAccount[], burns: ReadonlyMap<string, GateApproved>): CloseTransaction | null {
  const approvals = group.flatMap((a) => burns.get(a.address) ?? []);
  try {
    const t = closeTransaction(user, group, approvals);
    const mints = new Set([...t.plan.burns.map((b) => b.mint as string), ...(t.plan.harvests ?? []).map((h) => h.mint)]);
    return 1 + group.length + mints.size > API.maxSimulationAccounts ? null : t;
  } catch (error) {
    if (error instanceof CloseTransactionError && (error.code === 'too-large' || error.code === 'too-many')) return null;
    throw error;
  }
}

/**
 * First-fit decreasing: accounts that share a fee mint go in together (one harvest), then single accounts, richest first. A
 * transaction is assembled to measure it, which is the dear part, so singles are offered to each one as a whole run and backed off
 * only when the bytes say no, and a transaction that refused a fee group is not asked again for one as large.
 */
function pack(user: string, accounts: readonly TokenAccount[], burns: ReadonlyMap<string, GateApproved>): TokenAccount[][] {
  const feeGroups = new Map<string, TokenAccount[]>();
  const singles: TokenAccount[] = [];
  for (const account of [...accounts].sort(richestFirst)) {
    const { closability } = analyzeAccount(account);
    if ((closability.kind === 'close' || closability.kind === 'burn-close') && closability.harvest && account.mint !== null) feeGroups.set(account.mint, [...(feeGroups.get(account.mint) ?? []), account]);
    else singles.push(account);
  }
  const cap = burns.size > 0 ? BATCH.maxBurnClosePairsPerTransaction : BATCH.maxClosesPerTransaction;
  const fits = (group: readonly TokenAccount[]): boolean => group.length <= cap && transactionOf(user, group, burns) !== null;
  const bins: { accounts: TokenAccount[]; refused: number }[] = [];

  const groups = [...feeGroups].sort(([m, a], [n, b]) => b.length - a.length || byText(m, n)).map(([, group]) => group);
  for (let i = 0; i < groups.length; i += 1) {
    const group = groups[i] as TokenAccount[];
    const home = bins.find((bin) => {
      if (group.length >= bin.refused || bin.accounts.length + group.length > cap) return false;
      if (fits([...bin.accounts, ...group])) return true;
      bin.refused = group.length;
      return false;
    });
    if (home) {
      home.accounts.push(...group);
      continue;
    }
    let take = Math.min(group.length, cap);
    while (take > 1 && !fits(group.slice(0, take))) take -= 1;
    bins.push({ accounts: group.slice(0, take), refused: Number.POSITIVE_INFINITY });
    if (take < group.length) groups.splice(i + 1, 0, group.slice(take)); // a fee group too big for one transaction
  }

  let next = 0;
  for (let b = 0; next < singles.length; b += 1) {
    const bin = bins[b] ?? (bins[bins.push({ accounts: [], refused: 0 }) - 1] as (typeof bins)[number]);
    let take = Math.min(cap - bin.accounts.length, singles.length - next);
    while (take > 0 && !fits([...bin.accounts, ...singles.slice(next, next + take)])) take -= 1;
    bin.accounts.push(...singles.slice(next, next + take));
    next += take;
  }
  return bins.map((bin) => bin.accounts);
}

const chunks = <T>(list: readonly T[], size: number): T[][] => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

export function planBatches(input: { readonly reading: WalletReading; readonly burns?: readonly GateApproved[]; readonly priorityEstimate: number | null }): BatchPlan {
  const { reading, priorityEstimate } = input;
  const user = reading.owner;
  const approvals = new Map((input.burns ?? []).map((b) => [b.account as string, b]));
  const excluded: { account: Address; reason: ExclusionReason }[] = [];
  const toClose: TokenAccount[] = [];
  const toBurn: TokenAccount[] = [];
  const approved = new Map<string, GateApproved>();
  for (const account of reading.accounts) {
    const { closability } = analyzeAccount(account);
    const out = (reason: ExclusionReason) => excluded.push({ account: account.address, reason });
    // A never-funded address can still own token accounts (others paid their rent), but it cannot pay a fee.
    if (reading.ownerKind !== 'wallet') out(reading.ownerKind === 'unfunded' ? 'wallet-has-no-sol' : 'wallet-not-signable');
    else if (closability.kind === 'close') toClose.push(account);
    else if (closability.kind === 'burn-close') {
      const burn = approvals.get(account.address);
      // An approval is for one balance of one account: if either moved, it is not an approval any more.
      if (burn && burn.mint === account.mint && burn.rawAmount === account.amount && burn.decimals === account.decimals && burn.program === account.program) {
        toBurn.push(account);
        approved.set(account.address, burn);
      } else out('burn-not-approved');
    } else out(closability.kind === 'blocked' ? 'blocked' : 'kept');
  }

  const build = (purpose: 'close' | 'burn-close', accounts: readonly TokenAccount[], burns: ReadonlyMap<string, GateApproved>): PlannedTransaction[] =>
    pack(user, accounts, burns)
      .map((group) => {
        const ordered = [...group].sort((a, b) => byText(a.address, b.address));
        const t = transactionOf(user, ordered, burns) as CloseTransaction; // the same accounts that fitted, in another order
        return finish(user, purpose, ordered, t.plan, t.instructions, allowance(t.plan), priorityEstimate);
      })
      .filter((t) => {
        if (t.netLamports > 0n) return true;
        for (const a of t.accounts) excluded.push({ account: a.address, reason: 'costs-more-than-it-returns' });
        return false;
      })
      .sort((a, b) => (a.netLamports === b.netLamports ? byText(a.accounts[0]?.address ?? '', b.accounts[0]?.address ?? '') : a.netLamports > b.netLamports ? -1 : 1));

  const closes = build('close', toClose, new Map());
  const burns = build('burn-close', toBurn, approved);
  const all = [...closes, ...burns];
  const sum = (of: (t: PlannedTransaction) => bigint) => all.reduce((n, t) => n + of(t), 0n);
  const notices = all.some((t) => t.slower) ? [priorityEstimate === null ? NO_ESTIMATE_NOTICE : SLOWER_NOTICE] : [];
  if (excluded.some((e) => e.reason === 'wallet-has-no-sol')) notices.push(NO_SOL_NOTICE);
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
