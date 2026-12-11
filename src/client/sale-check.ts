// "Fails twice, the sale is blocked" (SPEC 4.6, decided with Gap 10): the independent check of a sale is attempted, and if
// the attempt fails for ANY reason (the independent RPC could not be reached or answered badly, or the verification found a
// violation) it is attempted once more, by the caller's closure, with a fresh build. A second failure blocks the sale with a
// plain message. There is no third attempt and no fallback to a weaker check, and a verification mismatch is never overridden.
import { SALE_BLOCKED_MESSAGE } from '@core/copy/run';
import {
  accountStateFromRaw,
  base58Of32Bytes,
  checkInputMint,
  closedAccountsOf,
  decodeTransaction,
  fromBase64,
  LookupTableError,
  lookupTablesFromAccounts,
  verifySale,
  writableAccountsOf,
  type ChainLookupTables,
  type ClientTerms,
  type DecodedTransaction,
  type SaleTerms,
  type StateMap,
  type Verdict,
  type Violation,
} from '@core/solana';
import { isUpstreamError } from '@core/upstream-error';

import { ReadError } from './account-reader';
import type { PublicNodeClient, RawAccount } from './publicnode';

export { SALE_BLOCKED_MESSAGE };

/** An answer that is no sale at all ("no quote", "not this much"): nothing to try again, and the reason is the user's to see. */
export class SaleRefused extends Error {
  readonly reason: 'no-quote' | 'not-all-at-once';
  constructor(reason: SaleRefused['reason']) {
    super(reason);
    this.name = 'SaleRefused';
    this.reason = reason;
  }
}

export interface InspectedSale {
  readonly verdict: Verdict;
  readonly bytes: Uint8Array;
  readonly tx: DecodedTransaction;
  readonly tables: ChainLookupTables;
}

/**
 * The browser's own check of a built sale (SPEC 4.6, GAP-10). Nothing the server says about the transaction is used: its bytes are
 * decoded here, every lookup table it names is read from the chain through the independent RPC, and so are the accounts it can
 * write; it is simulated there and judged by `verifySale` against the client's own terms. Throws when it cannot be checked.
 */
export async function inspectSale(built: { readonly transaction: string }, sale: ClientTerms<SaleTerms>, node: PublicNodeClient): Promise<InspectedSale> {
  const bytes = fromBase64(built.transaction);
  const named = [...new Set(decodeTransaction(bytes).lookupReferences.map((r) => r.table))];
  const contents = named.length > 0 ? await node.getMultipleAccounts(named) : [];
  const tables = lookupTablesFromAccounts(
    named.map((address, i) => {
      const account = contents[i];
      if (!account) throw new LookupTableError('a lookup table is not on the chain');
      return { address, owner: account.owner, data: account.data };
    }),
  );
  const tx = decodeTransaction(bytes, tables);
  const states = (addresses: readonly string[], rows: readonly (RawAccount | null)[]): StateMap =>
    new Map(addresses.map((address, i) => [address, rows[i] ? accountStateFromRaw({ address, lamports: rows[i].lamports, owner: rows[i].owner, data: rows[i].data, decodeAddress: base58Of32Bytes }) : null]));
  const writable = writableAccountsOf(tx);
  const pre = states(writable, await node.getMultipleAccounts(writable));
  // Of the writable accounts, the ones the delta check judges: the user's wallet, the user's token accounts and what is closed.
  const judged = [...new Set([sale.user, ...[...pre].filter(([, s]) => s?.token?.owner === sale.user).map(([a]) => a), ...closedAccountsOf(tx)])];
  const simulated = await node.simulateTransaction(built.transaction, judged);
  if (simulated.err !== null) throw new Error('SimulationFailed');
  // The mint's facts in the terms came through our own server; here they are read again through the independent RPC (R6.1).
  const [mintRow] = await node.getMultipleAccounts([sale.inputMint.address]);
  const mint = checkInputMint(sale, mintRow ?? null);
  const judgement = verifySale(tx, sale, pre, states(judged, simulated.accounts));
  const violations = [...(judgement.ok ? [] : judgement.violations), ...(mint.ok ? [] : mint.violations)];
  return { verdict: violations.length === 0 ? { ok: true } : { ok: false, violations }, bytes, tx, tables };
}

export type SaleCheck =
  | { readonly kind: 'verified' }
  | {
      readonly kind: 'blocked';
      readonly message: typeof SALE_BLOCKED_MESSAGE;
      /** Why each attempt failed: violation codes or an error name, never an address. */
      readonly attempts: readonly { readonly reason: 'violation' | 'error'; readonly codes: readonly string[] }[];
    };

/** `attempt` builds a fresh sale, reads the chain through the independent RPC and returns the verdict of `verifySale`. */
export async function checkSaleTwice(attempt: () => Promise<Verdict>): Promise<SaleCheck> {
  const failures: { reason: 'violation' | 'error'; codes: string[] }[] = [];
  for (let n = 1; n <= 2; n += 1) {
    try {
      const verdict = await attempt();
      if (verdict.ok) return { kind: 'verified' };
      failures.push({ reason: 'violation', codes: verdict.violations.map((v: Violation) => v.code) });
    } catch (error) {
      if (error instanceof SaleRefused) throw error;
      failures.push({ reason: 'error', codes: [error instanceof ReadError ? (error.apiCode ?? error.code) : isUpstreamError(error) ? error.code : error instanceof Error ? error.name : 'unknown'] });
    }
  }
  return { kind: 'blocked', message: SALE_BLOCKED_MESSAGE, attempts: failures };
}
