// The relay guard (roadmap R0.8): what a signed transaction must be before our RPC key sends it.
//
// IT IS DEFENCE IN DEPTH, NOT THE TRUST ANCHOR. The terms it checks against (the plan, or the sale) come from the same client
// that sends the transaction, so a client that lies about them passes. The check that protects the user is the client's own,
// before the wallet opens (R0.6: policy, then the balance delta over chain reads and a simulation). What this guard buys is that
// our Helius key and budget relay only transactions this app could have built, signed by the key that pays for them, of
// bounded size, at the pace the provider allows. It is an abuse control, and it says so in the answer it gives.
//
// Order, stopping at the first class of failure: size -> decode (with every lookup table read from the CHAIN through our RPC,
// never from the caller) -> exactly one valid signature of the user over the message -> the R0.6 policy for the purpose with
// the terms the client sent -> the send itself (one a second, preflight on).
import 'server-only';

import { API, BATCH } from '@core/constants';
import { address, mint } from '@core/address';
import { baseUnits, parseU64 } from '@core/money';
import {
  ADDRESS_LOOKUP_TABLE_PROGRAM,
  clientTerms,
  decodeTransaction,
  DecodeError,
  fromBase64,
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

export interface RelayDeps {
  /** Reads accounts from the chain (Helius `getMultipleAccounts`, base64). */
  readonly readAccounts: (addresses: readonly string[]) => Promise<readonly ({ readonly owner: string; readonly data: Uint8Array } | null)[]>;
  /** Sends the signed transaction (Helius `sendTransaction`, preflight on) and returns its signature. */
  readonly send: (base64: string) => Promise<string>;
  /** A seam for tests that exercise the policy with transactions nobody holds a key for; production uses `signatureProblem`. */
  readonly checkSignature?: typeof signatureProblem;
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

/** Decodes the transaction; a lookup table it names is read from the chain, and a table that cannot be read rejects it. */
async function decodeWithChainTables(bytes: Uint8Array, deps: RelayDeps): Promise<DecodedTransaction> {
  const first = decodeTransaction(bytes);
  if (first.lookupReferences.length === 0) return first;
  const tables = [...new Set(first.lookupReferences.map((r) => r.table))];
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
  return decodeTransaction(bytes, chain);
}

/** Runs every step and sends. Throws `ApiError('rejected', { reasons })` with our own fixed reason codes, or the send's UpstreamError. */
export async function relayTransaction(input: SendInput, deps: RelayDeps): Promise<{ signature: string }> {
  const bytes = fromBase64(input.transaction);
  if (bytes.length > BATCH.maxTransactionBytes) throw new ApiError('rejected', { reasons: ['transaction_too_large'] });

  let decoded: DecodedTransaction;
  try {
    decoded = await decodeWithChainTables(bytes, deps);
  } catch (error) {
    if (error instanceof DecodeError) throw new ApiError('rejected', { reasons: ['undecodable'] });
    throw error;
  }

  const problem = await (deps.checkSignature ?? signatureProblem)(bytes, input.user);
  if (problem !== null) throw new ApiError('rejected', { reasons: [problem] });

  const verdict = input.purpose === 'swap' ? verifyForRelay(decoded, { purpose: 'swap', user: input.user, sale: saleOf(input) }) : verifyForRelay(decoded, { purpose: input.purpose, user: input.user, plan: planOf(input) });
  if (!verdict.ok) throw new ApiError('rejected', { reasons: [...new Set(verdict.violations.map((v) => v.code))] });

  return { signature: await deps.send(input.transaction) };
}
