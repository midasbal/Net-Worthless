// What the client has agreed to, as opposed to what a server says (roadmap R0.6, threat model GAP-10).
//
// Every input of a policy or a delta check that states what SHOULD happen (the accounts to close, the burns, the amount to
// sell, the minimum to receive, the accounts expected to close, the temporary rent, the fee) comes from the client's own
// data: the consented plan, the user's typed amount, the client's own quote and slippage setting, the client's own
// chain reads. It never comes from a server response, including the Jupiter build response. The `ClientTerms` brand
// makes that visible in the types: the parsed build response (`JupiterBuildParts`) carries no such fields, and a value
// can only be given to a check by calling `clientTerms` on purpose. Lint allows the call only from named files
// (see eslint.config.mjs: the list is empty now and test/ is exempt; the relay guard at R0.8 and the close and sale flows at
// R4 are added when they exist).
//
// ORDER OF CHECKS. Callers use `verifySale` and `verifyClosePlan` (verify.ts) and nothing else: each runs the policy
// first and stops on any policy violation; only a transaction that passed the policy goes on to the balance-delta check,
// and the settlement (fee, expected closures, temporary rent, closed accounts) is derived from the verified transaction
// and the plan, never supplied separately.
import { THRESHOLDS } from '../constants';
import type { GateApproved, GateApprovedFacts } from '../gate';
import type { Brand } from '../brand';
import type { TokenProgramName } from './types';

export type ClientTerms<T> = Brand<Readonly<T>, 'ClientTerms'>;

/** Marks data as the client's own. Call it only with values the client produced or read from the chain itself. */
export function clientTerms<T>(value: T): ClientTerms<T> {
  return value as ClientTerms<T>;
}

export interface ClosePlan {
  /** The connected wallet: fee payer, close destination and authority of every instruction. */
  readonly user: string;
  /** Every account to close, including the accounts of the burns. */
  readonly closes: readonly { readonly account: string; readonly program: TokenProgramName }[];
  /** Burns, each one approved by the burn gate. A close-only plan has none. */
  readonly burns: readonly GateApproved[];
  /** Harvests of withheld fees (amendment A1), when adopted. */
  readonly harvests?: readonly { readonly mint: string; readonly sources: readonly string[] }[];
}

/**
 * The plan as the relay guard sees it (R0.8): the same facts, but each burn is plain `GateApprovedFacts`, because the server
 * can neither run the burn gate nor create a `GateApproved` value. A burn here proves "it matches the terms the client sent",
 * never "the gate approved it": `verifyClosePlan` (the client's own check) still requires the branded `ClosePlan`.
 */
export interface RelayClosePlan extends Omit<ClosePlan, 'burns'> {
  readonly burns: readonly GateApprovedFacts[];
}

export interface InputMintInfo {
  readonly address: string;
  /** The input token's mint is a Token-2022 mint. */
  readonly token2022: boolean;
  /** The program id of its transfer hook, or null when it has none. */
  readonly transferHookProgram: string | null;
  /** It carries an extension this app does not know. */
  readonly unknownExtension: boolean;
}

export interface SaleTerms {
  /** The connected wallet. */
  readonly user: string;
  /** The user's token account the sale takes from, read from the chain by the client. */
  readonly inputAccount: string;
  /** Required: a sale without a known input mint is rejected. */
  readonly inputMint: InputMintInfo;
  /** Raw units the user asked to sell. */
  readonly requestedAmount: bigint;
  /** The client's agreed minimum, in lamports: its own quote less its own slippage setting (`minimumReceivedFor`). */
  readonly minimumReceived: bigint;
}

/**
 * The minimum a quote and a slippage setting imply, with integer basis-point arithmetic:
 * floor(quoted x (10,000 - slippage_bps) / 10,000). Jupiter's own threshold is 1 lamport higher when the product is not
 * a whole number (both recordings), so this guarantee is at most 1 lamport more cautious than the program's.
 */
export function minimumReceivedFor(quotedOutAmount: bigint, slippageBps: bigint): bigint {
  if (quotedOutAmount < 0n || slippageBps < 0n || slippageBps > 10_000n) throw new RangeError('slippage must be between 0 and 10,000 basis points');
  return (quotedOutAmount * (10_000n - slippageBps)) / 10_000n;
}

/**
 * The least a sale is held to (R4.3): the client's own fresh quote `q`, less the one point a built route may fall short of it, less
 * the slippage setting `s`: floor(floor(q x (10,000 - 100) / 10,000) x (10,000 - s) / 10,000). A route must enforce at least this.
 */
export function agreedMinimumFor(ownQuoteOut: bigint, slippageBps: bigint): bigint {
  return minimumReceivedFor((ownQuoteOut * BigInt(10_000 - THRESHOLDS.priceMovedBps)) / 10_000n, slippageBps);
}

