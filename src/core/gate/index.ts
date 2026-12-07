// The burn gate's types (R3.4; SPEC 4.5, 6; planning/R34_DESIGN.md). A `GateApproved` value is one burn the gate approved: the
// account, its mint, the whole raw balance, the decimals, and until when. Only the evaluator creates one (lint), and a transaction
// is built only from a value the factory made, so a copy with something changed is not an approval.
import type { Address, Mint } from '../address';
import type { Brand } from '../brand';
import type { MarketDataState, QuoteResult } from '../domain';
import type { BaseUnits } from '../money';
import type { UntrustedText } from '../untrusted-text';

/** The facts of one burn. The relay sees these only: the server can neither run the gate nor make an approval. */
export interface GateApprovedFacts {
  readonly account: Address;
  readonly mint: Mint;
  /** The whole balance, in raw units, as read from the chain when the gate ran. */
  readonly rawAmount: BaseUnits;
  readonly decimals: number;
  readonly program: 'token' | 'token-2022';
}

/** What the gate found about asking the person (SPEC 4.5): the consent stamp is judged against this, not against a caller's word. */
export interface ConsentFacts {
  /** Typing is required: worth $1 or more, or of unknown value. */
  readonly typed: boolean;
  /** CoinGecko's symbol; null when it has none, as for an unlisted token. */
  readonly symbol: UntrustedText | null;
}

export type GateApproved = Brand<GateApprovedFacts & { /** Epoch ms from which it is stale. */ readonly expiresAt: number; readonly ask: ConsentFacts }, 'GateApproved'>;

/**
 * The quote condition of the burn gate, for a token CoinGecko answered about (a row, or none): Jupiter's plain "no quote"
 * (`atAnySize`). An error, a refusal we do not know, "not at once", a pending or skipped holding, an unreadable or unchecked
 * row: never. This is one condition, not the gate.
 */
export const quoteAllowsBurn = (quote: QuoteResult, marketData: MarketDataState): boolean =>
  (marketData === 'read' || marketData === 'unlisted') && quote.kind === 'noQuote' && quote.scope === 'atAnySize';

export { madeByGate, usableApproval } from './factory';
