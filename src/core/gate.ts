// The burn gate's output type (roadmap R3.4 produces it; defined now because the transaction policy of R0.6 accepts a
// burn only as one of these). A `GateApproved` value is the facts of one burn the gate approved: the account, its mint,
// the full raw balance read from the chain and the mint's decimals. Nothing outside the evaluator may create one.
import type { Address, Mint } from './address';
import type { Brand } from './brand';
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
