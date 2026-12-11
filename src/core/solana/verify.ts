// The two entry points callers use to judge a transaction before a wallet prompt or a relay (roadmap R0.6).
// Order, always: (1) the policy, over the decoded transaction and the client's own terms; any violation stops here and
// the balance-delta check never runs; (2) only for a transaction that passed the policy, the balance-delta check over the
// pre-state (every writable account read from the chain) and the simulated post-state. The settlement is derived here from
// the verified transaction and the plan: there is no separate input that could disagree with them.
import { PROGRAM_IDS } from '../constants';
import { checkCloseDelta, checkSwapDelta, type StateMap } from './delta';
import { decodeMintData } from './token-data';
import { closedAccountsOf, feeLamportsOf } from './introspect';
import { verifyTransaction } from './policy';
import type { ClientTerms, ClosePlan, RelayClosePlan, SaleTerms } from './terms';
import type { DecodedTransaction, Verdict } from './types';

/**
 * The facts about the input mint that the terms carry (a Token-2022 mint, its transfer hook, an unknown extension) were read through our
 * own server; this judges them against the mint as the independent RPC returns it (R6.1). Any difference, or a mint that cannot be read
 * as a mint, is a violation: a hook our server did not mention is exactly what the hook gate exists for.
 */
export function checkInputMint(sale: ClientTerms<SaleTerms>, mint: { readonly owner: string; readonly data: Uint8Array } | null): Verdict {
  const fail = (message: string): Verdict => ({ ok: false, violations: [{ code: 'input_mint_mismatch', message }] });
  if (mint === null) return fail('the input mint could not be read from the independent RPC');
  const is2022 = mint.owner === PROGRAM_IDS.token2022;
  if (!is2022 && mint.owner !== PROGRAM_IDS.token) return fail('the input mint is not owned by a token program');
  const decoded = decodeMintData(mint.data, is2022 ? 'token-2022' : 'token');
  if (!decoded.ok) return fail('the input mint does not decode');
  const terms = sale.inputMint;
  if (is2022 !== terms.token2022) return fail('the input mint\'s program is not the one the terms name');
  const hook = decoded.value.extensions.find((e) => e.kind === 'transferHook');
  const hookProgram = hook?.kind === 'transferHook' ? hook.programId : null;
  if (hookProgram !== terms.transferHookProgram) return fail('the input mint\'s transfer hook is not the one the terms name');
  if (decoded.value.extensions.some((e) => e.kind === 'unknown') && !terms.unknownExtension) return fail('the input mint carries an extension the terms do not know of');
  return { ok: true };
}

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
