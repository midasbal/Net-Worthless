// R1.6 (carry-over from R1.5): what a wallet may change between the transaction we prepared and the one it returns signed
// (planning/R16_DESIGN.md, WALLET_SIGNING.md). One comparison, used by the client before it keeps a signature and by the relay
// before it sends one. Pure. Allowed, and nothing else:
//   1. Lighthouse assertions that only read, after all of our instructions, naming no signer but the fee payer and making no
//      account writable that was not;
//   2. a higher compute-unit limit, up to the network maximum.
// Then the priority-fee cap again, on what was signed. The signature itself is `signatureProblem`'s.
import { BATCH, LIGHTHOUSE, PRIORITY_FEE_CAP_LAMPORTS, PROGRAM_IDS } from '../constants';
import { computeBudgetOf, effectiveComputeUnits, priorityFeeLamports } from './introspect';
import type { DecodedAccount, DecodedInstruction, DecodedTransaction, Purpose, Verdict, Violation, ViolationCode } from './types';

const SET_COMPUTE_UNIT_LIMIT = 2;

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((x, i) => x === b[i]);
const sameAccount = (a: DecodedAccount, b: DecodedAccount | undefined): boolean => b !== undefined && a.address === b.address && a.signer === b.signer && a.writable === b.writable;
const sameList = <T>(a: readonly T[], b: readonly T[], same: (x: T, y: T | undefined) => boolean): boolean => a.length === b.length && a.every((x, i) => same(x, b[i]));

const isUnitLimit = (i: DecodedInstruction): boolean => i.programId === PROGRAM_IDS.computeBudget && i.data[0] === SET_COMPUTE_UNIT_LIMIT && i.data.length === 5;
const unitsOf = (i: DecodedInstruction): number => new DataView(i.data.buffer, i.data.byteOffset, i.data.byteLength).getUint32(1, true);

/** A Lighthouse instruction that reads and compares, and nothing else. Its discriminator is its first byte. */
export function isReadOnlyAssertion(instruction: DecodedInstruction): boolean {
  const kind = instruction.data[0];
  return instruction.programId === LIGHTHOUSE.programId && !instruction.programFromLookupTable && kind !== undefined && LIGHTHOUSE.readOnlyAssertions.includes(kind);
}

export function checkSignedAgainstPrepared(prepared: DecodedTransaction, signed: DecodedTransaction, purpose: Purpose): Verdict {
  const violations: Violation[] = [];
  const add = (code: ViolationCode, message: string, instruction?: number) => violations.push(instruction === undefined ? { code, message } : { code, message, instruction });

  if (signed.size > BATCH.maxTransactionBytes) add('transaction_too_large', `${signed.size} bytes exceeds ${BATCH.maxTransactionBytes}`);
  if (prepared.hasUnresolvedLookups || signed.hasUnresolvedLookups) add('unresolved_lookup_tables', 'a lookup table was not resolved from chain data');
  if (signed.version !== prepared.version) add('signed_header_differs', 'the message version changed');
  if (signed.feePayer !== prepared.feePayer) add('signed_header_differs', 'the fee payer changed');
  if (signed.signatureSlots !== prepared.signatureSlots || !sameList(prepared.requiredSigners, signed.requiredSigners, (a, b) => a === b)) add('signed_header_differs', 'the required signers changed');
  if (signed.blockhash !== prepared.blockhash) add('signed_header_differs', 'the blockhash changed');
  if (JSON.stringify(signed.lookupReferences) !== JSON.stringify(prepared.lookupReferences)) add('signed_header_differs', 'the lookup tables changed');

  prepared.instructions.forEach((ours, index) => {
    const theirs = signed.instructions[index];
    if (!theirs || theirs.programId !== ours.programId || theirs.programFromLookupTable !== ours.programFromLookupTable || !sameList(ours.accounts, theirs.accounts, sameAccount)) {
      add('signed_instruction_differs', 'an instruction of ours is missing, moved or has other accounts', index);
    } else if (isUnitLimit(ours) && isUnitLimit(theirs)) {
      if (unitsOf(theirs) < unitsOf(ours)) add('compute_limit_lowered', 'the compute-unit limit was lowered', index);
      if (unitsOf(theirs) > BATCH.maxSwapComputeUnits) add('compute_limit_too_high', 'the compute-unit limit is above the maximum', index);
    } else if (!sameBytes(ours.data, theirs.data)) {
      add('signed_instruction_differs', 'the data of an instruction of ours changed', index);
    }
  });

  const writable = new Set([prepared.feePayer, ...prepared.instructions.flatMap((i) => i.accounts.filter((a) => a.writable).map((a) => a.address))]);
  signed.instructions.slice(prepared.instructions.length).forEach((added, n) => {
    const index = prepared.instructions.length + n;
    if (!isReadOnlyAssertion(added)) add('wallet_addition_not_allowed', 'an added instruction that is not a read-only assertion', index);
    else if (added.accounts.some((a) => (a.signer && a.address !== prepared.feePayer) || (a.writable && !writable.has(a.address)))) add('wallet_addition_not_allowed', 'an added assertion brings a signer or makes an account writable', index);
  });

  const budget = computeBudgetOf(signed);
  const cap = BigInt(purpose === 'swap' ? PRIORITY_FEE_CAP_LAMPORTS.swap : PRIORITY_FEE_CAP_LAMPORTS.closeOrBurn);
  if (budget.price !== undefined && priorityFeeLamports(budget.price, effectiveComputeUnits(budget)) > cap) add('priority_fee_exceeds_cap', 'the priority fee of the signed transaction is above the cap');

  return violations.length === 0 ? { ok: true } : { ok: false, violations };
}
