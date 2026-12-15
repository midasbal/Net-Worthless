// What a finished close has to tell. Kept apart from `close-flow`, which brings the executor: the screen imports this one, and
// nothing of the engine arrives with it.
import { RUN_TEXT } from '@core/copy/run';

import type { ActionResult } from './action-controller';
import type { BurnResult } from './burn-controller';
import type { SaleEnd } from './sale-screen';
import type { Outcome, TransactionReport } from './executor';

export interface Notice {
  /** `good` fades by itself; the others stay until dismissed. */
  readonly tone: 'good' | 'care' | 'refused';
  readonly outcome: Outcome | 'stopped';
  readonly text: string;
}

/**
 * What a finished run has to tell (APP_PLAN.md section 3, 10): outcomes only, one notice for each kind that happened. A refusal
 * is the only kind said assertively.
 */
export function noticesOf(result: ActionResult, landed: (accounts: number) => string): readonly Notice[] {
  const transactions: readonly TransactionReport[] = result.run?.transactions ?? [];
  const closed = transactions.filter((t) => t.outcome === 'confirmed').reduce((n, t) => n + t.accounts.length, 0);
  const told: Notice[] = closed > 0 ? [{ tone: 'good', outcome: 'confirmed', text: landed(closed) }] : [];
  for (const outcome of ['failed', 'expired', 'refused', 'held', 'unresolved', 'not-signed'] as const) {
    const first = transactions.find((t) => t.outcome === outcome);
    if (first) told.push({ tone: outcome === 'refused' ? 'refused' : 'care', outcome, text: first.explanation });
  }
  // A run that stopped before anything could be said of a transaction.
  if (told.length === 0 && result.explanation !== RUN_TEXT.done) told.push({ tone: 'care', outcome: 'stopped', text: result.explanation });
  return told;
}

/** The same for a burn: what was destroyed, then whatever else its transactions came to. */
export function burnNoticesOf(result: BurnResult, burned: (tokens: number) => string): readonly Notice[] {
  const told: Notice[] = result.burned.length > 0 ? [{ tone: 'good', outcome: 'confirmed', text: burned(result.burned.length) }] : [];
  const transactions = result.receipt?.transactions ?? [];
  for (const outcome of ['failed', 'expired', 'refused', 'held', 'unresolved', 'not-signed'] as const) {
    const first = transactions.find((t) => t.outcome === outcome);
    if (first) told.push({ tone: outcome === 'refused' ? 'refused' : 'care', outcome, text: first.explanation });
  }
  if (told.length === 0 && result.kind !== 'done') told.push({ tone: 'care', outcome: 'stopped', text: result.explanation });
  return told;
}

/** The same for a sale: what it came to, titled by what happened to the transaction. Only a sale that landed is good news. */
export function saleNoticesOf(result: SaleEnd): readonly Notice[] {
  if (result.kind === 'sold') return [{ tone: 'good', outcome: 'confirmed', text: result.explanation }];
  const outcome = result.outcome ?? 'stopped';
  return [{ tone: outcome === 'refused' ? 'refused' : 'care', outcome, text: result.explanation }];
}
