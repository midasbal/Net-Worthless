// R1.5: from what a simulation says to the accounts it means (planning/R15_DESIGN.md, decision 2). Pure. Only an error that a
// changed or refusing account can cause is blamed on an account; anything else could be our own fault, and dropping accounts
// would hide it. Sentences are provisional copy.
import { PROGRAM_IDS } from './constants';
import { REFUSAL_TEXT } from './copy/run';

/** What blaming needs of an instruction: one we built, or one decoded from a signed transaction. */
export interface BlamableInstruction {
  readonly programId: string;
  readonly accounts: readonly { readonly address: string }[];
  readonly data: Uint8Array;
}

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
function accountsOf(instruction: BlamableInstruction): string[] {
  if (instruction.programId !== PROGRAM_IDS.token && instruction.programId !== PROGRAM_IDS.token2022) return [];
  const [kind, sub] = instruction.data;
  if (kind === CLOSE_ACCOUNT || kind === BURN_CHECKED) return instruction.accounts.slice(0, 1).map((a) => a.address);
  // A harvest fails as a whole only for its mint, so all of its sources are concerned; a wrong source is skipped by the program
  // and shows at that account's own close, which is then the failing instruction.
  if (kind === TRANSFER_FEE_EXTENSION && sub === HARVEST) return instruction.accounts.slice(1).map((a) => a.address);
  return [];
}

const field = (value: unknown, key: string): unknown => (typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[key] : undefined);

/** The instruction an `InstructionError` names. */
export function failedInstruction<T>(err: unknown, instructions: readonly T[]): T | undefined {
  const failed = field(err, 'InstructionError');
  const index: unknown = Array.isArray(failed) ? failed[0] : undefined;
  return typeof index === 'number' ? instructions[index] : undefined;
}

/** `err` as the RPC returns it, against the instructions of the transaction that was simulated. */
export function blameOf(err: unknown, instructions: readonly BlamableInstruction[]): Blame {
  // The fee payer is the first account of the message.
  if (err === 'InsufficientFundsForFee' || err === 'AccountNotFound' || field(field(err, 'InsufficientFundsForRent'), 'account_index') === 0) return { kind: 'fee-payer' };
  const failed = field(err, 'InstructionError');
  if (!Array.isArray(failed)) return UNEXPECTED;
  const detail: unknown = failed[1];
  const instruction = failedInstruction(err, instructions);
  const custom = field(detail, 'Custom');
  const code = typeof custom === 'number' ? custom : typeof detail === 'string' && ACCOUNT_ERRORS.has(detail) ? detail : undefined;
  const accounts = instruction ? accountsOf(instruction) : [];
  return code === undefined || accounts.length === 0 ? UNEXPECTED : { kind: 'accounts', accounts, code };
}

/** Why an account was left out, from the error alone (a new read of the wallet usually says more). */
export function refusalSentence(code: number | string): string {
  switch (code) {
    case 1:
      return REFUSAL_TEXT.lowerBalance;
    case 11:
      return REFUSAL_TEXT.holdsTokens;
    case 17:
      return REFUSAL_TEXT.frozen;
    case 35:
      return REFUSAL_TEXT.withheldFees;
    default:
      return typeof code === 'number' ? REFUSAL_TEXT.refusedClose : REFUSAL_TEXT.changed;
  }
}

/** Solana's own error names are words in PascalCase; nothing else found in an error is ever repeated. */
const ERROR_NAME = /^(?:[A-Z][a-z]+)+$/;
const named = (value: unknown): value is string => typeof value === 'string' && value.length <= 48 && ERROR_NAME.test(value);
const small = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0xffff_ffff;

/**
 * What a simulation's `err` was, for a log line: the error's name, and for an instruction error its index and name or custom
 * number. Built only from those, so no text an upstream wrote (a URL, a key, an address) can pass through it.
 */
export function programErrorCategory(error: unknown): string {
  if (named(error)) return error;
  if (typeof error !== 'object' || error === null) return 'unrecognised';
  const [key, value] = Object.entries(error)[0] ?? [];
  if (key !== 'InstructionError') return named(key) ? key : 'unrecognised';
  const [index, why] = Array.isArray(value) ? (value as unknown[]) : [];
  if (!small(index)) return 'unrecognised';
  if (named(why)) return `InstructionError:${index}:${why}`;
  const [name, code] = typeof why === 'object' && why !== null ? (Object.entries(why)[0] ?? []) : [];
  if (name === 'Custom' && small(code)) return `InstructionError:${index}:Custom:${code}`;
  return `InstructionError:${index}:${named(name) ? name : 'unrecognised'}`;
}

