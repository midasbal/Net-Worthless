// The relay guard (roadmap R0.8): what a signed transaction must be before our RPC key sends it.
//
// IT IS DEFENCE IN DEPTH, NOT THE TRUST ANCHOR. The terms it checks against (the plan, or the sale) come from the same client
// that sends the transaction, so a client that lies about them passes. The check that protects the user is the client's own,
// before the wallet opens (R0.6: policy, then the balance delta over chain reads and a simulation). What this guard buys is that
// our Helius key and budget relay only transactions this app could have built, signed by the key that pays for them, of
// bounded size, at the pace the provider allows. It is an abuse control, and it says so in the answer it gives.
//
// Order, stopping at the first class of failure: size -> decode both transactions (with every lookup table read from the CHAIN
// through our RPC, never from the caller) -> exactly one valid signature of the user over the signed message -> the R0.6 policy for
// the purpose, with the terms the client sent, on the PREPARED transaction -> the signed one differs from it only as a wallet may
// (`checkSignedAgainstPrepared`, the client's own comparison) -> the send itself (one a second, preflight on).
import 'server-only';

import { API, BATCH } from '@core/constants';
import { address, mint } from '@core/address';
import { baseUnits, parseU64 } from '@core/money';
import {
  ADDRESS_LOOKUP_TABLE_PROGRAM,
  checkSignedAgainstPrepared,
  clientTerms,
  decodeTransaction,
  DecodeError,
  LookupTableError,
  lookupTablesFromAccounts,
  signatureProblem,
  verifyForRelay,
  type ChainLookupTables,
  type DecodedTransaction,
  type RelayClosePlan,
  type SaleTerms,
} from '@core/solana';

import { ApiError } from './api/framework';
import type { SendInput } from './api/inputs';
import { transactionBytes } from './api/transaction-text';

export interface RelayDeps {
  /** Reads accounts from the chain (Helius `getMultipleAccounts`, base64). */
  readonly readAccounts: (addresses: readonly string[]) => Promise<readonly ({ readonly owner: string; readonly data: Uint8Array } | null)[]>;
  /** Sends the signed transaction (Helius `sendTransaction`, preflight on) and returns its signature. */
  readonly send: (base64: string) => Promise<string>;
}

function planOf(input: Extract<SendInput, { purpose: 'close' | 'burn-close' }>) {
  const { plan } = input;
  const relayPlan: RelayClosePlan = {
    user: input.user,
    closes: plan.closes,
    burns: plan.burns.map((b) => ({ account: address(b.account), mint: mint(b.mint), rawAmount: baseUnits(parseU64(b.rawAmount)), decimals: b.decimals, program: b.program })),
    harvests: plan.harvests,
  };
  return clientTerms(relayPlan);
}

function saleOf(input: Extract<SendInput, { purpose: 'swap' }>) {
  const terms: SaleTerms = { user: input.user, inputAccount: input.sale.inputAccount, inputMint: input.sale.inputMint, requestedAmount: parseU64(input.sale.requestedAmount), minimumReceived: parseU64(input.sale.minimumReceived) };
  return clientTerms(terms);
}

/** Decodes the transactions; a lookup table either names is read from the chain, and a table that cannot be read rejects them. */
async function decodeWithChainTables(all: readonly Uint8Array[], deps: RelayDeps): Promise<DecodedTransaction[]> {
  const first = all.map((bytes) => decodeTransaction(bytes));
  const tables = [...new Set(first.flatMap((t) => t.lookupReferences.map((r) => r.table)))];
  if (tables.length === 0) return first;
  if (tables.length > API.maxLookupTablesRead) throw new ApiError('rejected', { reasons: ['too_many_lookup_tables'] });
  const accounts = await deps.readAccounts(tables);
  let chain: ChainLookupTables;
  try {
    chain = lookupTablesFromAccounts(
      tables.map((address, i) => {
        const account = accounts[i];
        if (!account || account.owner !== ADDRESS_LOOKUP_TABLE_PROGRAM) throw new LookupTableError('not a lookup table');
        return { address, owner: account.owner, data: account.data };
      }),
    );
  } catch (error) {
    if (error instanceof LookupTableError) throw new ApiError('rejected', { reasons: ['lookup_table_unreadable'] });
    throw error;
  }
  return all.map((bytes) => decodeTransaction(bytes, chain));
}

/** Runs every step and sends. Throws `ApiError('rejected', { reasons })` with our own fixed reason codes, or the send's UpstreamError. */
export async function relayTransaction(input: SendInput, deps: RelayDeps): Promise<{ signature: string }> {
  const { bytes, canonical } = transactionBytes(input.transaction);
  const prepared = transactionBytes(input.prepared).bytes;
  if (bytes.length > BATCH.maxTransactionBytes || prepared.length > BATCH.maxTransactionBytes) throw new ApiError('rejected', { reasons: ['transaction_too_large'] });

  // The signature needs no network: it is judged before the chain is asked anything (R6.1), so an unsigned body costs no read.
  const problem = await signatureProblem(bytes, input.user);
  if (problem !== null) throw new ApiError('rejected', { reasons: [problem] });

  let signed: DecodedTransaction;
  let ours: DecodedTransaction;
  try {
    [signed, ours] = (await decodeWithChainTables([bytes, prepared], deps)) as [DecodedTransaction, DecodedTransaction];
  } catch (error) {
    if (error instanceof DecodeError) throw new ApiError('rejected', { reasons: ['undecodable'] });
    throw error;
  }

  const verdict = input.purpose === 'swap' ? verifyForRelay(ours, { purpose: 'swap', user: input.user, sale: saleOf(input) }) : verifyForRelay(ours, { purpose: input.purpose, user: input.user, plan: planOf(input) });
  if (!verdict.ok) throw new ApiError('rejected', { reasons: [...new Set(verdict.violations.map((v) => v.code))] });
  const changes = checkSignedAgainstPrepared(ours, signed, input.purpose);
  if (!changes.ok) throw new ApiError('rejected', { reasons: [...new Set(changes.violations.map((v) => v.code))] });

  // What was verified is what is sent: the canonical encoding of the decoded bytes, never the client's string.
  return { signature: await deps.send(canonical) };
}
