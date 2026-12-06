// Turns the instruction groups of a Jupiter `/swap/v2/build` response into instructions for `assembleV0`.
// Groups are validated structurally here; whether they are acceptable is decided by the policies, on the assembled bytes.
import { base58Of32Bytes, fromBase64 } from './builders';
import type { AccountRoleName, InstructionSpec } from './types';

export class JupiterBuildError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'JupiterBuildError';
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function toInstruction(raw: unknown): InstructionSpec {
  if (!isRecord(raw) || typeof raw['programId'] !== 'string' || typeof raw['data'] !== 'string' || !Array.isArray(raw['accounts'])) throw new JupiterBuildError('malformed instruction group');
  const accounts = raw['accounts'].map((a: unknown) => {
    if (!isRecord(a) || typeof a['pubkey'] !== 'string' || typeof a['isSigner'] !== 'boolean' || typeof a['isWritable'] !== 'boolean') throw new JupiterBuildError('malformed instruction account');
    const role: AccountRoleName = a['isSigner'] ? (a['isWritable'] ? 'writable-signer' : 'readonly-signer') : a['isWritable'] ? 'writable' : 'readonly';
    return { address: a['pubkey'], role };
  });
  return { programId: raw['programId'], accounts, data: fromBase64(raw['data']) };
}

export interface JupiterBuildParts {
  readonly instructions: readonly InstructionSpec[];
  /** The recent blockhash and its last valid height, as Jupiter returned them. */
  readonly blockhash: string;
  readonly lastValidBlockHeight: bigint;
}

/** Order as in Jupiter's documentation: compute budget, other, setup, swap, cleanup, tip. */
export function partsFromJupiterBuild(body: unknown): JupiterBuildParts {
  if (!isRecord(body)) throw new JupiterBuildError('build response is not an object');
  const list = (key: string): unknown[] => {
    const value = body[key];
    return Array.isArray(value) ? value : [];
  };
  const single = (key: string): unknown[] => (body[key] === null || body[key] === undefined ? [] : [body[key]]);
  if (!isRecord(body['swapInstruction'])) throw new JupiterBuildError('build response has no swap instruction');
  const meta = body['blockhashWithMetadata'];
  if (!isRecord(meta) || !Array.isArray(meta['blockhash']) || meta['blockhash'].length !== 32 || meta['blockhash'].some((b) => !Number.isInteger(b) || b < 0 || b > 255)) throw new JupiterBuildError('build response has no usable blockhash');
  const height = meta['lastValidBlockHeight'];
  if (typeof height !== 'number' && typeof height !== 'string') throw new JupiterBuildError('build response has no last valid block height');
  // We never ask for a tip, so a tip instruction in the answer is a reason to stop (it would be a SOL transfer to a third party).
  if (body['tipInstruction'] !== null && body['tipInstruction'] !== undefined) throw new JupiterBuildError('build response carries a tip instruction that was not requested');
  const instructions = [
    ...list('computeBudgetInstructions'),
    ...list('otherInstructions'),
    ...list('setupInstructions'),
    ...single('swapInstruction'),
    ...single('cleanupInstruction'),
  ].map(toInstruction);
  return { instructions, blockhash: base58Of32Bytes(Uint8Array.from(meta['blockhash'] as number[])), lastValidBlockHeight: BigInt(height) };
}

/**
 * The only parameters a build request carries (SPEC 4.6): no tip, no fee account, no referral. The query is built from
 * typed fields so no other parameter can be added by accident.
 */
export function jupiterBuildQuery(input: { inputMint: string; outputMint: string; amount: bigint; taker: string; slippageBps: number }): Record<string, string> {
  return { inputMint: input.inputMint, outputMint: input.outputMint, amount: input.amount.toString(), taker: input.taker, slippageBps: String(input.slippageBps) };
}
