// R1.5: from what a simulation says to the accounts it means (planning/R15_DESIGN.md, decision 2). Pure. Only an error that a
// changed or refusing account can cause is blamed on an account; anything else could be our own fault, and dropping accounts
// would hide it. Sentences are provisional copy.
import { PROGRAM_IDS } from './constants';
import type { InstructionSpec } from './solana';

export type Blame =
  | { readonly kind: 'accounts'; readonly accounts: readonly string[]; readonly code: number | string }
  /** The fee payer lacks SOL: the funds rule's business, not an account's. */
  | { readonly kind: 'fee-payer' }
  | { readonly kind: 'unexpected' };

const UNEXPECTED: Blame = { kind: 'unexpected' };

/** Instruction errors that say an account's data or owner is not what the plan was made from. */
const ACCOUNT_ERRORS: ReadonlySet<string> = new Set(['InvalidAccountData', 'InvalidAccountOwner', 'IncorrectProgramId', 'UninitializedAccount']);

const CLOSE_ACCOUNT = 9;
const BURN_CHECKED = 15;
const TRANSFER_FEE_EXTENSION = 26;
const HARVEST = 4;

/** The token accounts an instruction of ours acts on; empty for one that acts on none (compute budget). */
function accountsOf(instruction: InstructionSpec): string[] {
  if (instruction.programId !== PROGRAM_IDS.token && instruction.programId !== PROGRAM_IDS.token2022) return [];
  const [kind, sub] = instruction.data;
  if (kind === CLOSE_ACCOUNT || kind === BURN_CHECKED) return instruction.accounts.slice(0, 1).map((a) => a.address);
  // A harvest fails as a whole only for its mint, so all of its sources are concerned; a wrong source is skipped by the program
  // and shows at that account's own close, which is then the failing instruction.
  if (kind === TRANSFER_FEE_EXTENSION && sub === HARVEST) return instruction.accounts.slice(1).map((a) => a.address);
  return [];
}

const field = (value: unknown, key: string): unknown => (typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[key] : undefined);

/** `err` as the RPC returns it, against the instructions of the transaction that was simulated. */
export function blameOf(err: unknown, instructions: readonly InstructionSpec[]): Blame {
  // The fee payer is the first account of the message.
  if (err === 'InsufficientFundsForFee' || err === 'AccountNotFound' || field(field(err, 'InsufficientFundsForRent'), 'account_index') === 0) return { kind: 'fee-payer' };
  const failed = field(err, 'InstructionError');
  if (!Array.isArray(failed)) return UNEXPECTED;
  const [index, detail] = failed as [unknown, unknown];
  const instruction = typeof index === 'number' ? instructions[index] : undefined;
  const custom = field(detail, 'Custom');
  const code = typeof custom === 'number' ? custom : typeof detail === 'string' && ACCOUNT_ERRORS.has(detail) ? detail : undefined;
  const accounts = instruction ? accountsOf(instruction) : [];
  return code === undefined || accounts.length === 0 ? UNEXPECTED : { kind: 'accounts', accounts, code };
}

/** Why an account was left out, from the error alone (a new read of the wallet usually says more). */
export function refusalSentence(code: number | string): string {
  switch (code) {
    case 1:
      return 'Its balance is lower than when the wallet was read.';
    case 11:
      return 'It holds tokens again, so it cannot be closed.';
    case 17:
      return "The token's issuer froze it.";
    case 35:
      return 'It holds transfer fees that were not moved out.';
    default:
      return typeof code === 'number' ? 'The network refused to close it.' : 'It changed since the wallet was read.';
  }
}
