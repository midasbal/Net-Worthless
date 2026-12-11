// Library-neutral types of the transaction toolkit (roadmap R0.6). Nothing here, and nothing exported from
// `@core/solana`, mentions a Kit type: addresses are plain strings, bytes are `Uint8Array`, amounts are `bigint`.
//
// WHERE THE INPUTS COME FROM. Every input of a policy or a delta check that says what should happen (the accounts to
// close, the burns, the requested amount, the client-agreed minimum, the accounts expected to close, the temporary rent
// and the fee) comes from the client's own data and never from a server response. See `terms.ts` (`ClientTerms`): the
// parsed Jupiter build response carries none of these fields, and a check accepts them only as `ClientTerms`.
import type { Brand } from '../brand';

export type AccountRoleName = 'readonly' | 'writable' | 'readonly-signer' | 'writable-signer';

export interface AccountSpec {
  readonly address: string;
  readonly role: AccountRoleName;
}

/** An instruction before it is placed in a message. */
export interface InstructionSpec {
  readonly programId: string;
  readonly accounts: readonly AccountSpec[];
  readonly data: Uint8Array;
}

/**
 * Lookup-table contents that were read from the chain (through `lookupTablesFromAccounts`), never taken from a
 * server's list. The brand is the point: a policy or a builder that needs tables accepts only this type.
 */
export type ChainLookupTables = Brand<Readonly<Record<string, readonly string[]>>, 'ChainLookupTables'>;

export interface AssembledTransaction {
  /** Wire bytes with empty signature slots, ready to simulate or hand to a wallet. */
  readonly bytes: Uint8Array;
  readonly base64: string;
  /** Serialised size in bytes, signature slots included. */
  readonly size: number;
}

export interface DecodedAccount {
  readonly address: string;
  readonly signer: boolean;
  readonly writable: boolean;
  /** Loaded through an address lookup table. */
  readonly fromLookupTable: boolean;
  /** False when the account sits in a lookup table whose contents were not supplied. */
  readonly resolved: boolean;
}

export interface DecodedInstruction {
  readonly programId: string;
  /** True when the program id is not a static key of the message (always a violation: programs must be static). */
  readonly programFromLookupTable: boolean;
  readonly accounts: readonly DecodedAccount[];
  readonly data: Uint8Array;
}

export interface LookupReference {
  readonly table: string;
  readonly writableIndexes: readonly number[];
  readonly readonlyIndexes: readonly number[];
}

export interface DecodedTransaction {
  readonly version: 'legacy' | 0;
  readonly feePayer: string;
  /** The static keys that must sign, in message order. */
  readonly requiredSigners: readonly string[];
  /** Signature slots in the wire encoding (equals the number of required signers when well formed). */
  readonly signatureSlots: number;
  readonly staticKeys: readonly string[];
  /** Every address a lookup table supplied (those that could be resolved), in the order the runtime loads them. */
  readonly loadedAddresses: readonly string[];
  /** Every static key with the role its header gives it: a key no instruction names is still locked, writable or not. */
  readonly staticAccounts: readonly { readonly address: string; readonly signer: boolean; readonly writable: boolean }[];
  readonly instructions: readonly DecodedInstruction[];
  readonly lookupReferences: readonly LookupReference[];
  /** Some lookup table was referenced and its contents were not supplied. */
  readonly hasUnresolvedLookups: boolean;
  readonly blockhash: string;
  readonly size: number;
}

export type ViolationCode =
  | 'unsupported_version'
  | 'fee_payer_not_user'
  | 'signer_count'
  | 'unresolved_lookup_tables'
  | 'program_not_allowed'
  | 'program_via_lookup_table'
  | 'instruction_not_allowed'
  | 'unknown_discriminator'
  | 'malformed_instruction'
  | 'close_destination_not_user'
  | 'authority_not_user'
  | 'compute_budget_not_allowed'
  | 'signed_header_differs'
  | 'signed_instruction_differs'
  | 'wallet_addition_not_allowed'
  | 'compute_limit_lowered'
  | 'compute_budget_duplicate'
  | 'compute_limit_too_high'
  | 'priority_fee_exceeds_cap'
  | 'transaction_too_large'
  | 'system_transfer_not_funding'
  | 'ata_not_for_user'
  | 'ata_not_wrapped_sol'
  | 'no_swap_instruction'
  | 'multiple_swap_instructions'
  | 'route_user_not_signer'
  | 'route_source_not_input'
  | 'route_destination_not_user'
  | 'hook_token_not_verified'
  | 'input_mint_missing'
  | 'plan_close_not_planned'
  | 'plan_burn_not_planned'
  | 'plan_harvest_not_planned'
  | 'plan_item_missing'
  | 'burn_mint_mismatch'
  | 'burn_amount_mismatch'
  | 'burn_decimals_mismatch'
  | 'multiple_associated_accounts'
  | 'temporary_account_not_closed'
  | 'route_amount_mismatch'
  | 'route_minimum_below_agreed'
  | 'route_slippage_mismatch'
  | 'route_fee_not_neutral'
  | 'route_source_mint_mismatch'
  | 'route_destination_mint_mismatch'
  | 'route_token_program_mismatch'
  | 'route_unexpected_account'
  | 'route_program_not_allowed'
  | 'duplicate_account'
  | 'sale_terms_invalid'
  | 'input_mint_mismatch'
  // delta check
  | 'state_not_covered'
  | 'wallet_changed'
  | 'token_account_changed'
  | 'input_increased'
  | 'input_decrease_exceeds_requested'
  | 'sol_increase_below_minimum'
  | 'unexpected_change'
  | 'account_not_closed'
  | 'returned_lamports_mismatch'
  | 'missing_state';

export interface Violation {
  readonly code: ViolationCode;
  readonly message: string;
  /** Index of the offending instruction, when there is one. */
  readonly instruction?: number;
}

export type Verdict = { readonly ok: true } | { readonly ok: false; readonly violations: readonly Violation[] };

export type Purpose = 'close' | 'burn-close' | 'swap';
export type TokenProgramName = 'token' | 'token-2022';
