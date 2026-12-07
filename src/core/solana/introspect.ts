// Facts a caller derives from a decoded transaction itself (not from any server): which accounts it can write, what
// the fee is, which accounts it closes. Callers read the chain for exactly the writable accounts and hand the result to
// the delta checks.
import { PROGRAM_IDS } from '../constants';
import type { DecodedInstruction, DecodedTransaction } from './types';

export const BASE_FEE_LAMPORTS_PER_SIGNATURE = 5_000n;
const MICRO_LAMPORTS_PER_LAMPORT = 1_000_000n;
const DEFAULT_UNITS_PER_INSTRUCTION = 200_000;
const MAX_UNITS = 1_400_000;
const CLOSE_ACCOUNT = 9;

const u32 = (data: Uint8Array, offset: number): number => new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(offset, true);
const u64 = (data: Uint8Array, offset: number): bigint => new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(offset, true);

/** Priority fee in lamports: compute-unit price x limit / 1,000,000, rounded up (SPEC 9). */
export const priorityFeeLamports = (microLamportsPerUnit: bigint, units: bigint): bigint => (microLamportsPerUnit * units + MICRO_LAMPORTS_PER_LAMPORT - 1n) / MICRO_LAMPORTS_PER_LAMPORT;

export interface ComputeBudget {
  readonly limit?: bigint;
  readonly price?: bigint;
  /** Instructions that are not compute-budget instructions. */
  readonly otherInstructions: number;
}

/** Reads the compute-unit limit and price (instruction kinds 2 and 3). A duplicate keeps the last one; the policy rejects duplicates. */
export function computeBudgetOf(tx: DecodedTransaction): ComputeBudget {
  let limit: bigint | undefined;
  let price: bigint | undefined;
  let otherInstructions = 0;
  for (const instruction of tx.instructions) {
    if (instruction.programId !== PROGRAM_IDS.computeBudget) {
      otherInstructions += 1;
      continue;
    }
    const { data } = instruction;
    if (data[0] === 2 && data.length === 5) limit = BigInt(u32(data, 1));
    if (data[0] === 3 && data.length === 9) price = u64(data, 1);
  }
  return { ...(limit === undefined ? {} : { limit }), ...(price === undefined ? {} : { price }), otherInstructions };
}

/** The compute units the runtime will allow: the limit instruction, else 200,000 per other instruction, at most 1,400,000. */
export function effectiveComputeUnits(budget: ComputeBudget): bigint {
  return budget.limit ?? BigInt(Math.min(DEFAULT_UNITS_PER_INSTRUCTION * budget.otherInstructions, MAX_UNITS));
}

/** Base fee (5,000 lamports per signature) plus the priority fee the transaction itself sets. */
export function feeLamportsOf(tx: DecodedTransaction): bigint {
  const budget = computeBudgetOf(tx);
  const priority = budget.price === undefined ? 0n : priorityFeeLamports(budget.price, effectiveComputeUnits(budget));
  return BASE_FEE_LAMPORTS_PER_SIGNATURE * BigInt(tx.signatureSlots) + priority;
}

/** Every writable account of the transaction, static and lookup-resolved (an unresolved lookup shows as `unresolved:...`). */
export function writableAccountsOf(tx: DecodedTransaction): string[] {
  const seen = new Set<string>();
  for (const instruction of tx.instructions) for (const account of instruction.accounts) if (account.writable) seen.add(account.address);
  // The fee payer is writable even if no instruction names it.
  seen.add(tx.feePayer);
  return [...seen];
}

const isTokenClose = (instruction: DecodedInstruction): boolean =>
  (instruction.programId === PROGRAM_IDS.token || instruction.programId === PROGRAM_IDS.token2022) && instruction.data.length === 1 && instruction.data[0] === CLOSE_ACCOUNT;

/** The accounts a transaction closes with CloseAccount, in order. */
export function closedAccountsOf(tx: DecodedTransaction): string[] {
  return tx.instructions.filter(isTokenClose).flatMap((i) => (i.accounts[0] ? [i.accounts[0].address] : []));
}
