// Core domain types (roadmap R0.4). Types only: behaviour belongs to the items that use them
// (R1.1 reader, R1.4 planner, R2.x valuation, R3.x market record, R4.x actions, R5.1 receipt).
// Amounts are bigint raw units plus decimals; USD values and prices are `Decimal`; timestamps are epoch milliseconds
// taken from an injected clock (X5); text from tokens or upstreams is `UntrustedText` (X4).
import type { Address, Mint, Signature } from './address';
import type { Brand } from './brand';
import type { BaseUnits, Decimal, Lamports, TokenAmount } from './money';
import type { UntrustedText } from './untrusted-text';

export type EpochMs = number;
/** A UTC calendar day, `YYYY-MM-DD`. */
export type IsoDay = Brand<string, 'IsoDay'>;

// ---- accounts and holdings ------------------------------------------------------------------------------------

export type TokenProgramKind = 'token' | 'token-2022';
export type TokenAccountState = 'initialized' | 'frozen' | 'uninitialized';

/**
 * Token-2022 extensions that matter here. `interestBearing` and `scaledUiAmount` are mint extensions that change
 * the displayed amount: such an account is valued from `uiAmount` (the exact `uiAmountString`), while transactions
 * always use the raw amount (A8). Anything else the reader meets is kept as `unknown`, never dropped.
 */
export type TokenAccountExtension =
  | { readonly kind: 'transferFeeAmount'; readonly withheldAmount: BaseUnits }
  | { readonly kind: 'transferHookAccount'; readonly transferring: boolean }
  | { readonly kind: 'nonTransferableAccount' }
  | { readonly kind: 'pausableAccount' }
  | { readonly kind: 'immutableOwner' }
  | { readonly kind: 'interestBearing'; readonly uiAmount: Decimal }
  | { readonly kind: 'scaledUiAmount'; readonly uiAmount: Decimal }
  | { readonly kind: 'unknown'; readonly name: UntrustedText };

export interface TokenAccount {
  readonly address: Address;
  readonly program: TokenProgramKind;
  readonly mint: Mint;
  readonly owner: Address;
  readonly amount: TokenAmount;
  readonly state: TokenAccountState;
  readonly delegate: Address | null;
  /** Null when the owner is the close authority; an address when someone else can close the account. */
  readonly closeAuthority: Address | null;
  /** The account's rent deposit, read per account, never assumed. */
  readonly lamports: Lamports;
  /** Native wrapped SOL account. */
  readonly isNative: boolean;
  readonly extensions: readonly TokenAccountExtension[];
}

export const STATUSES = ['Blocked', 'Empty', 'Dust', 'Sellable', 'CantSellNow', 'NoMarket', 'Unquoted'] as const;
/** Mutually exclusive, evaluated in this order (SPEC 4.2). */
export type Status = (typeof STATUSES)[number];

export type BlockedReason = 'frozen-with-balance' | 'withheld-transfer-fee' | 'foreign-close-authority';

/** Orthogonal to the status: a holding can carry any combination (SPEC 7). */
export interface HoldingFlags {
  readonly token2022: boolean;
  readonly unlisted: boolean;
  readonly collectible: boolean;
  readonly approximate: boolean;
}

/**
 * What CoinGecko's answer says about a token (R0.7 follow-up): `read` (a row was read), `unlisted` (the answer has no row for
 * it) or `unreadable` (its row was malformed). An unreadable token is never priced, never "unlisted" and never "no market",
 * so it cannot pass the burn gate, and it is left out of both header totals.
 */
export type MarketDataState = 'read' | 'unlisted' | 'unreadable';

export interface Holding {
  readonly mint: Mint;
  readonly accounts: readonly [TokenAccount, ...TokenAccount[]];
  /** Sum over the accounts. */
  readonly amount: TokenAmount;
  readonly name: UntrustedText | null;
  readonly symbol: UntrustedText | null;
  readonly flags: HoldingFlags;
  readonly status: Status;
  readonly blockedReasons: readonly BlockedReason[];
  /** What CoinGecko lists for the whole balance; null when unlisted or priced at nothing. */
  readonly listedValueUsd: Decimal | null;
  readonly marketData: MarketDataState;
  readonly quote: QuoteResult;
}

// ---- quotes ---------------------------------------------------------------------------------------------------

export type SkipReason = 'dust' | 'unlisted' | 'zero-reserve';

export type QuoteResult =
  | { readonly kind: 'pending' }
  | { readonly kind: 'skipped'; readonly reason: SkipReason }
  | { readonly kind: 'ok'; readonly outAmount: Lamports; readonly priceImpact: Decimal; readonly quotedAt: EpochMs }
  /** The upstream said "Failed to get quotes": one state, never split into "no route" and "not tradable". */
  | { readonly kind: 'noQuote'; readonly scope: 'atFullSize' | 'atAnySize' }
  /** A failed lookup is never a verdict (X6): a transient error leaves the holding unquoted. */
  | { readonly kind: 'error'; readonly transient: boolean; readonly code: string };

// ---- market record and evidence -------------------------------------------------------------------------------

export interface MarketRecord {
  readonly mint: Mint;
  readonly mode: 'display' | 'gate';
  readonly poolsListed: number;
  readonly poolsChecked: number;
  /** True when paging stopped before the pool's creation day: the first day is "or earlier". */
  readonly firstTradeOrEarlier: boolean;
  readonly firstTradeDay: IsoDay | null;
  readonly lastMeaningfulDay: IsoDay | null;
  readonly tradingDays: number;
  readonly volume30dUsd: Decimal;
  /** Highest daily close on a day with at least the meaningful-day volume. Candle prices are JSON doubles. */
  readonly peak: { readonly day: IsoDay; readonly closeUsd: Decimal; readonly dayVolumeUsd: Decimal } | null;
  /** CoinGecko's own last-trade stamp for the price-source pool. */
  readonly lastTradeAt: EpochMs | null;
  readonly checkedAt: EpochMs;
}

/** One typed fact for an evidence line; the line is built from facts, never from free text (SPEC 4.2, 8.1). */
export type EvidenceFact =
  | { readonly kind: 'pool-liquidity'; readonly usd: Decimal }
  | { readonly kind: 'last-trade'; readonly at: EpochMs }
  | { readonly kind: 'trades-24h'; readonly count: number }
  | { readonly kind: 'jupiter-no-quote' }
  | { readonly kind: 'top-holders-share'; readonly top: number; readonly shareBps: number; readonly risk: true }
  | { readonly kind: 'mint-authority'; readonly present: boolean; readonly risk: true }
  | { readonly kind: 'freeze-authority'; readonly present: boolean; readonly risk: true };

// ---- actions --------------------------------------------------------------------------------------------------

export type ActionPurpose = 'close' | 'burn-close' | 'swap';

export interface PlannedAccount {
  readonly account: Address;
  readonly mint: Mint;
  readonly program: TokenProgramKind;
  readonly rent: Lamports;
  /** Present for burn+close: the tokens destroyed before the account is closed. */
  readonly burn?: TokenAmount;
}

/** One transaction's worth of work: a single purpose, never mixed. */
export interface Batch {
  readonly purpose: ActionPurpose;
  readonly accounts: readonly PlannedAccount[];
}

export interface ActionPlan {
  readonly purpose: ActionPurpose;
  readonly batches: readonly Batch[];
  /** Left out of every batch, with the reason shown to the user. */
  readonly excluded: readonly { readonly account: Address; readonly reason: BlockedReason }[];
  readonly totalRent: Lamports;
  /** Plans are never cached: this is the read the plan was derived from. */
  readonly derivedAt: EpochMs;
}

export type TxOutcome =
  | { readonly kind: 'confirmed'; readonly signature: Signature }
  | { readonly kind: 'failed'; readonly signature: Signature; readonly code: string }
  | { readonly kind: 'simulation-failed'; readonly code: string }
  | { readonly kind: 'rejected-by-user' }
  /** The blockhash expired; whether the signature landed is checked before any rebuild. */
  | { readonly kind: 'expired'; readonly signature: Signature };

export interface Receipt {
  /** Receipts state that they reflect `confirmed` state (X2). */
  readonly commitment: 'confirmed';
  readonly builtAt: EpochMs;
  readonly transactions: readonly { readonly purpose: ActionPurpose; readonly outcome: TxOutcome }[];
  readonly accountsClosed: number;
  /** Sum of the lamports of the accounts closed, from transaction metadata (A12). */
  readonly grossReturned: Lamports;
  /** The wallet's balance difference, fees included: signed, so a bigint and not `Lamports`. */
  readonly netChange: bigint;
  readonly burned: readonly { readonly mint: Mint; readonly amount: TokenAmount }[];
  /** What was planned and did not happen. */
  readonly undone: readonly Address[];
}
