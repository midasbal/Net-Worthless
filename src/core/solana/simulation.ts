// What a transaction must be to be simulated through our RPC key (roadmap R0.8 follow-up). The simulation route serves the
// close and burn+close transactions the browser builds; it is not a generic simulator. Without a plan there is no per-item check
// here (that is the policy's job, with the client's terms); this is the program-level gate: only the programs a close or a burn
// needs, no lookup tables, within the network's size limit.
import { BATCH, PROGRAM_IDS } from '../constants';
import { decodeTransaction, DecodeError } from './decode';

export type SimulationProblem = 'undecodable' | 'transaction_too_large' | 'lookup_tables_not_allowed' | 'program_not_allowed';

const ALLOWED = new Set<string>([PROGRAM_IDS.token, PROGRAM_IDS.token2022, PROGRAM_IDS.computeBudget]);

/** Empty when the transaction may be simulated; otherwise every problem found, as fixed codes. Never throws. */
export function simulationProblems(bytes: Uint8Array): SimulationProblem[] {
  if (bytes.length > BATCH.maxTransactionBytes) return ['transaction_too_large'];
  let tx;
  try {
    tx = decodeTransaction(bytes);
  } catch (error) {
    if (error instanceof DecodeError) return ['undecodable'];
    throw error;
  }
  const problems: SimulationProblem[] = [];
  if (tx.lookupReferences.length > 0) problems.push('lookup_tables_not_allowed');
  if (tx.instructions.some((i) => i.programFromLookupTable || !ALLOWED.has(i.programId))) problems.push('program_not_allowed');
  return problems;
}
