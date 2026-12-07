// R1.3: the instructions of ONE close or burn+close transaction and the plan that `verifyClosePlan` and the relay check them
// against (planning/R13_DESIGN.md). Order: every burn, then one harvest per fee mint (amendment A1), then every close. Which
// accounts share a transaction and the compute-budget values are the batch planner's (R1.4); a group that cannot fit the planning
// limit with those instructions added is refused here, because a harvest makes bytes bind before the count does. Nothing signs or sends.
import { analyzeAccount } from './closability';
import { BATCH } from './constants';
import type { TokenAccount } from './domain';
import { madeByConsent, usableConsent, type ConsentedBurn } from './consent';
import type { GateApproved } from './gate';
import { assembleV0, burnChecked, closeAccount, harvestWithheldTokensToMint, setComputeUnitLimit, setComputeUnitPrice, setLoadedAccountsDataSizeLimit, type ClosePlan, type InstructionSpec } from './solana';

export type CloseRefusal = 'empty' | 'too-many' | 'too-large' | 'duplicate' | 'not-the-users' | 'wrong-outcome' | 'burn-mismatch'
  /** The approval is stale or was not made by the burn gate, or the person's consent was not stamped on it. */
  | 'burn-not-approved';

/** A group of accounts that must not become a transaction: a fault in the caller, named by a fixed code. */
export class CloseTransactionError extends Error {
  readonly code: CloseRefusal;
  constructor(code: CloseRefusal) {
    super(code);
    this.name = 'CloseTransactionError';
    this.code = code;
  }
}

/** What the planner puts in front of every close or burn transaction (SPEC 9 (5)). */
export const computeBudgetInstructions = (units: number, microLamportsPerUnit: bigint): InstructionSpec[] => [setComputeUnitLimit(units), setComputeUnitPrice(microLamportsPerUnit), setLoadedAccountsDataSizeLimit(BATCH.loadedAccountsDataLimitBytes)];

/** Stands in for the blockhash wherever only the size or the shape matters; a simulation replaces it. */
export const PLACEHOLDER_BLOCKHASH = '1'.repeat(32);

/** The serialised size with the compute-budget instructions; neither their values nor the blockhash change it. */
const plannedSize = (user: string, instructions: readonly InstructionSpec[]): number =>
  assembleV0({ feePayer: user, blockhash: PLACEHOLDER_BLOCKHASH, lastValidBlockHeight: 0n, instructions: [...computeBudgetInstructions(0, 0n), ...instructions] }).size;

export interface CloseTransaction {
  readonly purpose: 'close' | 'burn-close';
  readonly instructions: readonly InstructionSpec[];
  readonly plan: ClosePlan;
}

/**
 * Without `burns`, every account must be one the analysis closes; with them, one it burns and closes, each with the burn the gate
 * approved for exactly its balance and the person consented to. The user is fee payer, authority and the destination of the rent.
 */
export function closeTransaction(user: string, accounts: readonly TokenAccount[], burns: readonly ConsentedBurn[] = [], nowMs: number = Number.POSITIVE_INFINITY): CloseTransaction {
  const purpose = burns.length > 0 ? 'burn-close' : 'close';
  if (accounts.length === 0) throw new CloseTransactionError('empty');
  if (accounts.length > (purpose === 'close' ? BATCH.maxClosesPerTransaction : BATCH.maxBurnClosePairsPerTransaction)) throw new CloseTransactionError('too-many');
  if (new Set(accounts.map((a) => a.address)).size !== accounts.length) throw new CloseTransactionError('duplicate');
  if (purpose === 'burn-close' && burns.length !== accounts.length) throw new CloseTransactionError('burn-mismatch');
  if (!burns.every(madeByConsent)) throw new CloseTransactionError('burn-not-approved');

  const approved: GateApproved[] = [];
  const harvestSources = new Map<string, string[]>();
  for (const account of accounts) {
    if (account.owner !== user) throw new CloseTransactionError('not-the-users');
    const { closability } = analyzeAccount(account);
    if ((closability.kind !== 'close' && closability.kind !== 'burn-close') || closability.kind !== purpose) throw new CloseTransactionError('wrong-outcome');
    if (purpose === 'burn-close') {
      const consented = burns.find((b) => b.approval.account === account.address);
      const burn = consented?.approval;
      if (!consented || !burn || burn.mint !== account.mint || burn.rawAmount !== account.amount || burn.decimals !== account.decimals || burn.program !== account.program) throw new CloseTransactionError('burn-mismatch');
      if (!usableConsent(consented, nowMs)) throw new CloseTransactionError('burn-not-approved');
      approved.push(burn);
    }
    if (closability.harvest && account.mint !== null) harvestSources.set(account.mint, [...(harvestSources.get(account.mint) ?? []), account.address]);
  }
  const harvests = [...harvestSources].map(([mint, sources]) => ({ mint, sources }));
  const instructions = [
    ...approved.map((b) => burnChecked({ account: b.account, mint: b.mint, authority: user, amount: b.rawAmount, decimals: b.decimals, program: b.program })),
    ...harvests.map(harvestWithheldTokensToMint),
    ...accounts.map((a) => closeAccount({ account: a.address, destination: user, owner: user, program: a.program })),
  ];
  if (plannedSize(user, instructions) > BATCH.planningLimitBytes) throw new CloseTransactionError('too-large');
  return { purpose, instructions, plan: { user, closes: accounts.map((a) => ({ account: a.address, program: a.program })), burns: approved, harvests } };
}
