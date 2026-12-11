// Raw transaction bytes -> a plain description of what the transaction contains (roadmap R0.6).
// Kit API names used: `getTransactionDecoder` (wire bytes -> signatures and message bytes) and
// `getCompiledTransactionMessageDecoder` (message bytes -> header, static accounts, instructions, lookup references).
import { getAddressDecoder, getCompiledTransactionMessageDecoder, getCompiledTransactionMessageEncoder, getTransactionDecoder, getTransactionEncoder } from '@solana/kit';

import type { ChainLookupTables, DecodedAccount, DecodedInstruction, DecodedTransaction, LookupReference } from './types';

export class DecodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DecodeError';
  }
}

/** The program that owns every address lookup table account. */
export const ADDRESS_LOOKUP_TABLE_PROGRAM = 'AddressLookupTab1e1111111111111111111111111';

const LOOKUP_TABLE_HEADER_BYTES = 56;
const LOOKUP_TABLE_STATE = 1;
const ADDRESS_BYTES = 32;

export class LookupTableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LookupTableError';
  }
}

/**
 * Parses lookup-table accounts read from the chain (account owner and raw data from `getMultipleAccounts`). This is
 * the only way to obtain `ChainLookupTables`: a list given by a server cannot be turned into one.
 */
export function lookupTablesFromAccounts(accounts: readonly { address: string; owner: string; data: Uint8Array }[]): ChainLookupTables {
  const decoder = getAddressDecoder();
  const tables: Record<string, string[]> = {};
  for (const account of accounts) {
    if (account.owner !== ADDRESS_LOOKUP_TABLE_PROGRAM) throw new LookupTableError('account is not owned by the address lookup table program');
    const { data } = account;
    if (data.length < LOOKUP_TABLE_HEADER_BYTES || (data.length - LOOKUP_TABLE_HEADER_BYTES) % ADDRESS_BYTES !== 0) throw new LookupTableError('lookup table data has an invalid length');
    const state = new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(0, true);
    if (state !== LOOKUP_TABLE_STATE) throw new LookupTableError('lookup table account is not initialised');
    const list: string[] = [];
    for (let offset = LOOKUP_TABLE_HEADER_BYTES; offset < data.length; offset += ADDRESS_BYTES) list.push(decoder.decode(data.subarray(offset, offset + ADDRESS_BYTES)));
    tables[account.address] = list;
  }
  return tables as unknown as ChainLookupTables;
}

/**
 * Decodes a wire transaction. Lookup-table accounts are resolved only through `tables` (chain data); a table that is
 * referenced and not supplied leaves its accounts unresolved, which every policy rejects.
 */
const sameBytes = (a: ArrayLike<number>, b: ArrayLike<number>): boolean => a.length === b.length && Array.from(a).every((byte, i) => byte === b[i]);

export function decodeTransaction(bytes: Uint8Array, tables?: ChainLookupTables): DecodedTransaction {
  let compiled: ReturnType<ReturnType<typeof getCompiledTransactionMessageDecoder>['decode']>;
  let signatureSlots: number;
  try {
    const transaction = getTransactionDecoder().decode(bytes);
    signatureSlots = Object.keys(transaction.signatures).length;
    compiled = getCompiledTransactionMessageDecoder().decode(transaction.messageBytes);
    // Canonical or nothing (R6.1): the decoder is lenient (a count written in more bytes than it needs, bytes after the message), the
    // network is not, and a check made on one reading of the bytes must be a check of the only reading there is. What is checked is what
    // is re-encoded, and it must be exactly what came in.
    if (!sameBytes(getTransactionEncoder().encode(transaction), bytes) || !sameBytes(getCompiledTransactionMessageEncoder().encode(compiled), transaction.messageBytes)) {
      throw new DecodeError('not the canonical encoding');
    }
  } catch {
    throw new DecodeError('not a decodable transaction');
  }
  if (compiled.version !== 'legacy' && compiled.version !== 0) throw new DecodeError('unsupported transaction version');

  const { header, staticAccounts } = compiled;
  const staticKeys = [...staticAccounts];
  const feePayer = staticKeys[0];
  if (feePayer === undefined) throw new DecodeError('transaction has no accounts');
  const requiredSigners = staticKeys.slice(0, header.numSignerAccounts);

  const lookupReferences: LookupReference[] = ('addressTableLookups' in compiled ? (compiled.addressTableLookups ?? []) : []).map((l) => ({
    table: l.lookupTableAddress,
    writableIndexes: [...l.writableIndexes],
    readonlyIndexes: [...l.readonlyIndexes],
  }));

  // Loaded accounts follow the static keys: every table's writable indexes first, then every table's readonly indexes.
  let hasUnresolvedLookups = false;
  const loaded: { address: string; writable: boolean; resolved: boolean }[] = [];
  for (const [writable, pick] of [
    [true, (r: LookupReference) => r.writableIndexes],
    [false, (r: LookupReference) => r.readonlyIndexes],
  ] as const) {
    for (const reference of lookupReferences) {
      const list = tables?.[reference.table];
      for (const index of pick(reference)) {
        const resolved = list?.[index];
        if (resolved === undefined) hasUnresolvedLookups = true;
        loaded.push({ address: resolved ?? `unresolved:${reference.table}[${index}]`, writable, resolved: resolved !== undefined });
      }
    }
  }

  const signersEnd = header.numSignerAccounts;
  const writableSignersEnd = signersEnd - header.numReadonlySignerAccounts;
  const writableNonSignersEnd = staticKeys.length - header.numReadonlyNonSignerAccounts;
  const accountAt = (index: number): DecodedAccount => {
    const key = staticKeys[index];
    if (key !== undefined) {
      const signer = index < signersEnd;
      const writable = signer ? index < writableSignersEnd : index < writableNonSignersEnd;
      return { address: key, signer, writable, fromLookupTable: false, resolved: true };
    }
    const entry = loaded[index - staticKeys.length];
    if (entry === undefined) throw new DecodeError('instruction refers to an account that does not exist');
    return { address: entry.address, signer: false, writable: entry.writable, fromLookupTable: true, resolved: entry.resolved };
  };

  const instructions: DecodedInstruction[] = compiled.instructions.map((instruction) => {
    const programId = staticKeys[instruction.programAddressIndex];
    return {
      programId: programId ?? accountAt(instruction.programAddressIndex).address,
      programFromLookupTable: programId === undefined,
      accounts: (instruction.accountIndices ?? []).map(accountAt),
      data: Uint8Array.from(instruction.data ?? []),
    };
  });

  return {
    version: compiled.version,
    feePayer,
    requiredSigners,
    signatureSlots,
    staticKeys,
    loadedAddresses: loaded.filter((l) => l.resolved).map((l) => l.address),
    staticAccounts: staticKeys.map((_, index) => {
      const { address, signer, writable } = accountAt(index);
      return { address, signer, writable };
    }),
    instructions,
    lookupReferences,
    hasUnresolvedLookups,
    blockhash: compiled.lifetimeToken,
    size: bytes.length,
  };
}
