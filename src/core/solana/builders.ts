// Instruction and message builders over Kit and the exact-pinned program clients. Library types stop at this file's
// boundary: callers pass strings, bytes and bigints and get `InstructionSpec` or bytes back.
import { getSetComputeUnitLimitInstruction, getSetComputeUnitPriceInstruction, getSetLoadedAccountsDataSizeLimitInstruction } from '@solana-program/compute-budget';
import { getBurnCheckedInstruction, getCloseAccountInstruction } from '@solana-program/token';
import { getHarvestWithheldTokensToMintInstruction } from '@solana-program/token-2022';
import {
  AccountRole,
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  compressTransactionMessageUsingAddressLookupTables,
  createTransactionMessage,
  getAddressDecoder,
  getAddressEncoder,
  getBase64Decoder,
  getBase64Encoder,
  getProgramDerivedAddress,
  getTransactionEncoder,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
} from '@solana/kit';

import { PROGRAM_IDS } from '../constants';
import type { AccountRoleName, AssembledTransaction, ChainLookupTables, InstructionSpec, TokenProgramName } from './types';

const ROLE: Record<AccountRoleName, AccountRole> = {
  readonly: AccountRole.READONLY,
  writable: AccountRole.WRITABLE,
  'readonly-signer': AccountRole.READONLY_SIGNER,
  'writable-signer': AccountRole.WRITABLE_SIGNER,
};
const ROLE_NAME = new Map<AccountRole, AccountRoleName>([
  [AccountRole.READONLY, 'readonly'],
  [AccountRole.WRITABLE, 'writable'],
  [AccountRole.READONLY_SIGNER, 'readonly-signer'],
  [AccountRole.WRITABLE_SIGNER, 'writable-signer'],
]);

export const programIdOf = (program: TokenProgramName): string => (program === 'token' ? PROGRAM_IDS.token : PROGRAM_IDS.token2022);

interface KitInstructionLike {
  readonly programAddress: string;
  readonly accounts?: readonly { readonly address: string; readonly role: AccountRole }[];
  readonly data?: Uint8Array | { readonly [index: number]: number; readonly length?: number };
}

function toSpec(instruction: KitInstructionLike): InstructionSpec {
  return {
    programId: instruction.programAddress,
    accounts: (instruction.accounts ?? []).map((a) => ({ address: a.address, role: ROLE_NAME.get(a.role) ?? 'readonly' })),
    data: Uint8Array.from((instruction.data ?? []) as ArrayLike<number>),
  };
}

/** CloseAccount: the account's rent goes to `destination`; `owner` is the authority (the user in every plan we build). */
export function closeAccount(input: { account: string; destination: string; owner: string; program: TokenProgramName }): InstructionSpec {
  const instruction = getCloseAccountInstruction(
    { account: address(input.account), destination: address(input.destination), owner: address(input.owner) },
    { programAddress: address(programIdOf(input.program)) },
  );
  return toSpec(instruction);
}

/** BurnChecked with the account's own decimals and its token program id. */
export function burnChecked(input: { account: string; mint: string; authority: string; amount: bigint; decimals: number; program: TokenProgramName }): InstructionSpec {
  const instruction = getBurnCheckedInstruction(
    { account: address(input.account), mint: address(input.mint), authority: address(input.authority), amount: input.amount, decimals: input.decimals },
    { programAddress: address(programIdOf(input.program)) },
  );
  return toSpec(instruction);
}

/** Token-2022 HarvestWithheldTokensToMint: permissionless; moves the withheld fees of `sources` to the mint (amendment A1). */
export function harvestWithheldTokensToMint(input: { mint: string; sources: readonly string[] }): InstructionSpec {
  const instruction = getHarvestWithheldTokensToMintInstruction({ mint: address(input.mint), sources: input.sources.map((s) => address(s)) });
  return toSpec(instruction);
}

export function setLoadedAccountsDataSizeLimit(bytes: number): InstructionSpec {
  return toSpec(getSetLoadedAccountsDataSizeLimitInstruction({ accountDataSizeLimit: bytes }));
}

export function setComputeUnitLimit(units: number): InstructionSpec {
  return toSpec(getSetComputeUnitLimitInstruction({ units }));
}

/** Compute-unit price in micro-lamports per compute unit. */
export function setComputeUnitPrice(microLamports: bigint): InstructionSpec {
  return toSpec(getSetComputeUnitPriceInstruction({ microLamports }));
}

export interface AssembleInput {
  readonly feePayer: string;
  /** A base58 blockhash. Simulation with `replaceRecentBlockhash` accepts any 32-byte value. */
  readonly blockhash: string;
  readonly lastValidBlockHeight: bigint;
  readonly instructions: readonly InstructionSpec[];
  /** Tables read from the chain; accounts found in them are loaded through the table instead of listed. */
  readonly lookupTables?: ChainLookupTables;
}

/** Assembles a version 0 message, compiles it unsigned (empty signature slots) and encodes the wire bytes. */
export function assembleV0(input: AssembleInput): AssembledTransaction {
  const instructions = input.instructions.map((spec) => ({
    programAddress: address(spec.programId),
    accounts: spec.accounts.map((a) => ({ address: address(a.address), role: ROLE[a.role] })),
    data: spec.data,
  }));
  const base = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(address(input.feePayer), m),
    (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: input.blockhash as never, lastValidBlockHeight: input.lastValidBlockHeight }, m),
    (m) => appendTransactionMessageInstructions(instructions, m),
  );
  const tables = input.lookupTables
    ? Object.fromEntries(Object.entries(input.lookupTables).map(([table, list]) => [address(table), list.map((a) => address(a))]))
    : undefined;
  const message = tables ? compressTransactionMessageUsingAddressLookupTables(base, tables) : base;
  const bytes = Uint8Array.from(getTransactionEncoder().encode(compileTransaction(message as typeof base)));
  return { bytes, base64: toBase64(bytes), size: bytes.length };
}

export const toBase64 = (bytes: Uint8Array): string => getBase64Decoder().decode(bytes);
export const fromBase64 = (text: string): Uint8Array => Uint8Array.from(getBase64Encoder().encode(text));

/** The base58 text of 32 bytes (a blockhash or an address). */
export const base58Of32Bytes = (bytes: Uint8Array): string => getAddressDecoder().decode(bytes);

export const isSerializedSizeWithin = (assembled: AssembledTransaction, limit: number): boolean => assembled.size <= limit;

/** The 32 bytes behind an address string (test support and lookup-table writers). */
export const bytesOfAddress = (value: string): Uint8Array => Uint8Array.from(getAddressEncoder().encode(address(value)));

/** The wallet's associated token account for a mint: the one account Jupiter sells from and pays into. */
export async function associatedTokenAddress(owner: string, mint: string, program: TokenProgramName): Promise<string> {
  const encoder = getAddressEncoder();
  const seeds = [owner, programIdOf(program), mint].map((value) => encoder.encode(address(value)));
  return (await getProgramDerivedAddress({ programAddress: address(PROGRAM_IDS.associatedToken), seeds }))[0];
}
