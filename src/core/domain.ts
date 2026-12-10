// Core domain types (roadmap R0.4). Types only: behaviour belongs to the items that use them
// (R1.1 reader, R1.4 planner, R2.x valuation, R3.x market record, R4.x actions, R5.1 receipt).
// Amounts are bigint raw units plus decimals; USD values and prices are `Decimal`; timestamps are epoch milliseconds
// taken from an injected clock (X5); text from tokens or upstreams is `UntrustedText` (X4).
import type { Address, Mint, Signature } from './address';
import type { Brand } from './brand';
import type { BaseUnits, Decimal, Lamports, TokenAmount } from './money';
import type { AccountExtensionData, MintExtensionData } from './solana';

export type EpochMs = number;
/** A UTC calendar day, `YYYY-MM-DD`. */
export type IsoDay = Brand<string, 'IsoDay'>;

// ---- accounts and holdings ------------------------------------------------------------------------------------

export type TokenProgramKind = 'token' | 'token-2022';

/**
 * What the reader (R1.1) says an account is, in plain classes. R1.2 turns these into the closability and the user-facing status;
 * nothing here is a guess: whatever the reader cannot be sure of is `unreadable` or `unknown-extension`, with its reason.
 */
export type AccountCondition =
  /** Zero balance, nothing in the way: closing returns the rent. */
  | { readonly kind: 'closable-empty' }
  /** Zero balance and frozen: the close itself is not blocked by the freeze. */
  | { readonly kind: 'frozen-empty' }
  /** Zero balance and something stops the close. */
  | { readonly kind: 'empty-blocked'; readonly reasons: readonly EmptyBlockedReason[] }
  | { readonly kind: 'holding' }
  | { readonly kind: 'frozen-holding' }
  /** Holds tokens of a mint the issuer has paused: no transfer and no burn until it is unpaused. */
  | { readonly kind: 'paused-holding' }
  | { readonly kind: 'non-transferable' }
  /** An extension on the account or its mint that this app does not know (or cannot decode): treated conservatively. */
  | { readonly kind: 'unknown-extension'; readonly where: 'account' | 'mint' | 'both'; readonly typeIds: readonly number[] }
  /** The account or its mint could not be read exactly. */
  | { readonly kind: 'unreadable'; readonly reason: UnreadableReason };

export type EmptyBlockedReason = 'withheld-fees' | 'foreign-close-authority' | 'confidential-balance';
/** A fact that does not change the condition but that a screen or an action must respect; `reason` is the plain sentence. */
export type AccountFlag =
  | { readonly kind: 'cpi-guard'; readonly reason: string }
  | { readonly kind: 'permanent-delegate'; readonly delegate: Address; readonly reason: string }
  | { readonly kind: 'permissioned-burn'; readonly authority: Address; readonly reason: string }
  | { readonly kind: 'confidential-mint-burn'; readonly reason: string }
  | { readonly kind: 'confidential-balance'; readonly reason: string };

export type UnreadableReason =
  | 'malformed-account'
  | 'wrong-program'
  | 'wrong-owner'
  | 'mint-missing'
  | 'malformed-mint'
  | 'mint-program-mismatch'
  | 'inexact-number';

/** An amount shown to the user that is not simply raw / 10^decimals: computed exactly (no floats) from the mint's extension. */
export interface DisplayAmount {
  readonly basis: 'raw' | 'interest-bearing' | 'scaled-ui-amount';
  /** The amount in whole tokens, never with more places than the mint's decimals: exact for `raw`; rounded as the token program rounds for the other bases. */
  readonly value: Decimal;
  /** True when the value depends on an extension's configuration and the clock (the chain's own display figure may differ in the last digits). */
  readonly derived: boolean;
  /** The clock the derived value was computed at. */
  readonly at: EpochMs;
}

export interface TokenAccount {
  readonly address: Address;
  readonly program: TokenProgramKind;
  /** Null when the account itself could not be decoded. */
  readonly mint: Mint | null;
  readonly owner: Address | null;
  readonly amount: BaseUnits | null;
  readonly decimals: number | null;
  /** Lamports held (the rent returned on close; older accounts hold more); null when not exactly readable. */
  readonly lamports: Lamports | null;
  readonly delegate: Address | null;
  readonly delegatedAmount: BaseUnits | null;
  /** Null when the owner is the close authority; an address when someone else can close the account. */
  readonly closeAuthority: Address | null;
  readonly frozen: boolean;
  /** Native wrapped SOL: closing returns all of its lamports. */
  readonly isNative: boolean;
  readonly condition: AccountCondition;
  /** One plain sentence saying why the condition is what it is. */
  readonly explanation: string;
  readonly flags: readonly AccountFlag[];
  readonly accountExtensions: readonly AccountExtensionData[];
  readonly mintExtensions: readonly MintExtensionData[];
  /** Whether the mint has these authorities, as read from the chain; null when the mint was not read. */
  readonly mintAuthorities: { readonly mint: boolean; readonly freeze: boolean; /** The mint authority is a program's address (off the curve). */ readonly mintByProgram: boolean } | null;
  readonly display: DisplayAmount | null;
}

export const STATUSES = ['Blocked', 'Empty', 'Dust', 'Collectible', 'Sellable', 'CantSellNow', 'NoMarket', 'Unquoted'] as const;
/**
 * Mutually exclusive, evaluated in this order (SPEC 4.2). A status is about SELLING: `Blocked` means the tokens cannot be sold or
 * moved, not that nothing can be done with the account. Whether it may be burned is a separate matter (R1.2's closability).
 */
export type Status = (typeof STATUSES)[number];

/** Why an account can be neither closed nor burned (R1.2). */
export type BlockedReason = 'frozen-with-balance' | 'paused' | 'withheld-transfer-fee' | 'foreign-close-authority' | 'confidential-balance' | 'unsupported-extension' | 'unreadable';

/**
 * What CoinGecko's answer says about a token (R0.7 follow-up): `read` (a row was read), `unlisted` (the answer has no row for
 * it), `unreadable` (its row was malformed) or `unchecked` (no answer: its batch failed). An unreadable or unchecked token is
 * never priced, never "unlisted" and never "no market", so it cannot pass the burn gate, and it is left out of both header totals.
 */
export type MarketDataState = 'read' | 'unlisted' | 'unreadable' | 'unchecked';

// ---- quotes ---------------------------------------------------------------------------------------------------

export type SkipReason =
  | 'dust'
  | 'unlisted'
  | 'collectible'
  | 'zero-reserve'
  /** Frozen, paused or non-transferable: it cannot be moved, so no sale of it can be asked for. */
  | 'cannot-move';

export type QuoteResult =
  | { readonly kind: 'pending' }
  | { readonly kind: 'skipped'; readonly reason: SkipReason }
  | {
      readonly kind: 'ok';
      /** What a sale could bring, never more: the quote's out amount, less the token's own transfer fee, floored. */
      readonly sellable: Lamports;
      readonly quotedOut: Lamports;
      /** A signed fraction; negative is less than the tokens' market value. Null when Jupiter gives no usable figure. */
      readonly priceImpact: Decimal | null;
      readonly quotedAt: EpochMs;
      /** The token takes a fee when it moves (A14). */
      readonly approximate: boolean;
      /** Jupiter's own valuation of the amount quoted (its `inUsdValue`); null or absent when it gave none that can be read. Never in a total. */
      readonly inputValueUsd?: Decimal | null;
      /** The SOL price in dollars that Jupiter's valuation of what it pays implies (`outUsdValue` over the SOL out); for the cross-check. */
      readonly impliedSolUsd?: Decimal | null;
    }
  /**
   * Jupiter's verdict ("Failed to get quotes" is one state, never split into "no route" and "not tradable"). `atAnySize`: that
   * plain refusal, which stands for every size (R2.4). `atFullSize`: "Insufficient liquidity", a market for less than this;
   * `part` says how much and for what when known (evidence only, never counted as sellable). Only `atAnySize` can count for a burn.
   */
  | {
      readonly kind: 'noQuote';
      readonly scope: 'atFullSize' | 'atAnySize';
      readonly part: { readonly amount: BaseUnits; readonly sellable: Lamports; /** Jupiter's own quoted output for it, before a token's transfer fee: what a sale of the part is measured against. Absent in older answers. */ readonly quotedOut?: Lamports } | null;
      readonly quotedAt: EpochMs;
    }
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
  /** Read from the mint itself: the delegate can move or burn any holder's tokens. */
  | { readonly kind: 'permanent-delegate'; readonly delegate: Address; readonly risk: true }
  | { readonly kind: 'freeze-authority'; readonly present: boolean; readonly risk: true };

// ---- actions --------------------------------------------------------------------------------------------------

export type ActionPurpose = 'close' | 'burn-close' | 'swap';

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
