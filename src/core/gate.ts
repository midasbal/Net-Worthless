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
 * The only quote result that may count towards a burn: a positive "no quote", with the smaller sizes refused too, for a token
 * CoinGecko answered about (a row, or none). An error, a refusal we do not know, "not at once", a pending or skipped holding,
 * an unreadable or unchecked row: never. This is one of the gate's conditions, not the gate (SPEC 6; R3.4).
 */
export const quoteAllowsBurn = (quote: QuoteResult, marketData: MarketDataState): boolean =>
  (marketData === 'read' || marketData === 'unlisted') && quote.kind === 'noQuote' && quote.scope === 'atAnySize' && quote.partsRefused;
