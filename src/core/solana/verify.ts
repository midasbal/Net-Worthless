// The two entry points callers use to judge a transaction before a wallet prompt or a relay (roadmap R0.6).
// Order, always: (1) the policy, over the decoded transaction and the client's own terms; any violation stops here and
// the balance-delta check never runs; (2) only for a transaction that passed the policy, the balance-delta check over the
// pre-state (every writable account read from the chain) and the simulated post-state. The settlement is derived here from
// the verified transaction and the plan: there is no separate input that could disagree with them.
import { checkCloseDelta, checkSwapDelta, type StateMap } from './delta';
import { closedAccountsOf, feeLamportsOf } from './introspect';
import { verifyTransaction } from './policy';
import type { ClientTerms, ClosePlan, RelayClosePlan, SaleTerms } from './terms';
import type { DecodedTransaction, Verdict } from './types';

export function verifySale(tx: DecodedTransaction, sale: ClientTerms<SaleTerms>, pre: StateMap, post: StateMap): Verdict {
  const policy = verifyTransaction(tx, { user: sale.user, purpose: 'swap', sale });
  if (!policy.ok) return policy;
  // The policy has established that the only account the sale closes is the wrapped-SOL account it created, and that it
  // is closed; the simulation reports the fee as deducted. Rent left locked is therefore 0.
  return checkSwapDelta({
    user: sale.user,
    tx,
    sale,
    settlement: { feeLamports: feeLamportsOf(tx), temporaryRentLamports: 0n, expectedClosed: new Set(closedAccountsOf(tx)) },
    pre,
    post,
  });
}

/**
 * The policy alone, for the relay guard (R0.8): the server has no pre-state and runs no simulation of its own here, so there is
 * no balance-delta step. The terms are the client's own claims, so this is an abuse control: it proves the transaction is one
 * this app could have built for those terms, not that the terms are honest.
 */
export function verifyForRelay(tx: DecodedTransaction, terms: { readonly purpose: 'close' | 'burn-close'; readonly user: string; readonly plan: ClientTerms<RelayClosePlan> } | { readonly purpose: 'swap'; readonly user: string; readonly sale: ClientTerms<SaleTerms> }): Verdict {
  return verifyTransaction(tx, terms.purpose === 'swap' ? { user: terms.user, purpose: 'swap', sale: terms.sale } : { user: terms.user, purpose: terms.purpose, plan: terms.plan });
}

export function verifyClosePlan(
  tx: DecodedTransaction,
  purpose: 'close' | 'burn-close',
  plan: ClientTerms<ClosePlan>,
  pre: StateMap,
  post: StateMap,
  options: { readonly maxBytes?: number } = {},
): Verdict {
  const policy = verifyTransaction(tx, { user: plan.user, purpose, plan, ...(options.maxBytes === undefined ? {} : { maxBytes: options.maxBytes }) });
  if (!policy.ok) return policy;
  return checkCloseDelta({ user: plan.user, tx, settlement: { closed: plan.closes.map((c) => c.account), feeLamports: feeLamportsOf(tx) }, pre, post });
}
