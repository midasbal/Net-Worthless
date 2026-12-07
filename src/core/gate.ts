// The burn gate's output type (roadmap R3.4 produces it; defined now because the transaction policy of R0.6 accepts a
// burn only as one of these). A `GateApproved` value is the facts of one burn the gate approved: the account, its mint,
// the full raw balance read from the chain and the mint's decimals. Nothing outside the evaluator may create one.
import type { Address, Mint } from './address';
import type { Brand } from './brand';
import type { MarketDataState, QuoteResult } from './domain';
import type { BaseUnits } from './money';

export interface GateApprovedFacts {
  readonly account: Address;
  readonly mint: Mint;
  /** The whole balance, in raw units, as read from the chain when the gate ran. */
  readonly rawAmount: BaseUnits;
  readonly decimals: number;
  readonly program: 'token' | 'token-2022';
}

export type GateApproved = Brand<GateApprovedFacts, 'GateApproved'>;

/**
 * The quote condition of the burn gate, for a token CoinGecko answered about (a row, or none): Jupiter's plain "no quote"
 * (`atAnySize`), or a token that can never be transferred, so that no sale can exist. An error, a refusal we do not know, "not at
 * once", a pending or otherwise skipped holding, an unreadable or unchecked row: never. This is one condition, not the gate
 * (SPEC 6; R3.4): the account must also be one R1.2 says can be burned.
 */
export const quoteAllowsBurn = (quote: QuoteResult, marketData: MarketDataState): boolean =>
  (marketData === 'read' || marketData === 'unlisted') && ((quote.kind === 'noQuote' && quote.scope === 'atAnySize') || (quote.kind === 'skipped' && quote.reason === 'non-transferable'));
