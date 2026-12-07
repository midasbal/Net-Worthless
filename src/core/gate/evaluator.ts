// R3.4: the burn gate (SPEC 4.5, 6; planning/R34_DESIGN.md). Pure. A burn cannot be undone, so the answer is "keep" unless BOTH
// signals are positively established, from fresh readings: Jupiter refused the whole balance outright, and CoinGecko shows no
// market (no pool at all, or every pool read and quiet, with its own last-trade time old). Missing data is never evidence.
import { analyzeAccount, transferBlocks } from '../closability';
import { MARKET_RECORD, THRESHOLDS } from '../constants';
import type { KEEP_REASON } from '../copy/gate';
import type { QuoteResult } from '../domain';
import type { ValuedHolding } from '../market';
import type { RecordReading } from '../market-analysis';
import { fromInteger, lt, type Decimal } from '../money';
import { SOL_MINT } from '../sellable';
import type { UntrustedText } from '../untrusted-text';
import type { OwnerKind } from '../wallet-reading';
import type { Address, Mint } from '../address';
import { createGateApproved } from './factory';
import { quoteAllowsBurn, type GateApproved } from '.';

export type KeepReason = keyof typeof KEEP_REASON;

export interface GateInput {
  /** One mint's holding, from a chain reading and CoinGecko's pricing answer. */
  readonly holding: ValuedHolding;
  readonly ownerKind: OwnerKind;
  /** When the wallet was read (epoch ms). */
  readonly readAt: number;
  /** Jupiter's answer, with the raw amount it was asked about; null when it was not asked. */
  readonly quote: { readonly result: QuoteResult; readonly amount: bigint } | null;
  /** The market record read for the gate, and when; null when it was not read. */
  readonly market: { readonly record: RecordReading; readonly readAt: number } | null;
  readonly nowMs: number;
}

/** What the verdict rests on, for the screen and the confirmation (R4). */
export interface GateEvidence {
  readonly signal: 'no-pool' | 'quiet-pools' | null;
  readonly quotedAt: number | null;
  readonly pools: { readonly listed: number; readonly checked: number } | null;
  readonly lastTrade: number | null;
  readonly lastMeaningfulDay: number | null;
  /** CoinGecko's last-trade time from pricing (epoch seconds). */
  readonly stamp: number | null;
}

/** What consent needs (SPEC 4.5, A15): R4 asks it. */
export interface Consent {
  readonly mint: Mint;
  /** CoinGecko's value of the holding, at the current price or the old one; null when it has none. */
  readonly valueUsd: Decimal | null;
  /** Typing is required: worth $1 or more, or of unknown value, which is not a value of zero. */
  readonly typed: boolean;
  readonly symbol: UntrustedText | null;
}

export type GateVerdict = { readonly mint: Mint; readonly evidence: GateEvidence; readonly consent: Consent; /** Jupiter's answer that was judged. */ readonly quote: GateInput['quote'] } & (
  | { readonly kind: 'eligible'; readonly approvals: readonly GateApproved[] }
  | { readonly kind: 'keep'; readonly reasons: readonly KeepReason[] }
);

const DAY = 86_400;
const TYPED_FROM = fromInteger(BigInt(THRESHOLDS.typedConsentUsd));

/** What keeps a holding whatever any market says: checked first, and cheaply, before anything is asked. */
export function accountReasons(holding: ValuedHolding, ownerKind: OwnerKind): KeepReason[] {
  const reasons = new Set<KeepReason>(holding.accounts.flatMap(transferBlocks));
  if (holding.mint === SOL_MINT || holding.accounts.some((a) => a.isNative)) reasons.add('wrapped-sol');
  if (holding.decimals === 0) reasons.add('collectible');
  // Every account of the mint must be one R1.2 would burn and close, or none is approved.
  if (reasons.size === 0 && (holding.decimals === null || holding.accounts.some((a) => analyzeAccount(a).closability.kind !== 'burn-close'))) reasons.add('account');
  if (ownerKind === 'program-owned') reasons.add('program-owned');
  return [...reasons];
}

/**
 * A program can still mint it: pool shares and deposit receipts look like this, and neither signal can tell, since such a token has
 * no market and no route by its nature. Kept (the builder's decision, R4.1). Jupiter is still asked, CoinGecko's pools are not.
 */
export const mintedByProgram = (holding: ValuedHolding): boolean => holding.accounts.some((a) => a.mintAuthorities?.mintByProgram === true);

function mintReasons(holding: ValuedHolding): KeepReason[] {
  if (mintedByProgram(holding)) return ['program-minted'];
  // A mint that was not read says nothing about who can mint it.
  return holding.accounts.some((a) => a.mintAuthorities === null) ? ['account'] : [];
}

function quoteReasons({ holding, quote, nowMs }: GateInput): KeepReason[] {
  if (!quote || quote.result.kind === 'pending' || quote.result.kind === 'skipped') return ['not-asked'];
  const { result } = quote;
  if (result.kind === 'error') return ['quote-error'];
  if (result.kind === 'ok') return ['sells'];
  const reasons: KeepReason[] = result.scope === 'atFullSize' ? ['not-at-once'] : [];
  if (nowMs - result.quotedAt >= MARKET_RECORD.gateFreshMs) reasons.push('quote-stale');
  if (quote.amount !== holding.raw) reasons.push('quote-other-amount');
  return reasons;
}

/** CoinGecko's side: the reasons it does not establish "no market", or which way it does. */
function marketSignal({ holding, market, nowMs }: GateInput): { reasons: KeepReason[]; signal: GateEvidence['signal'] } {
  const { reading } = holding;
  const keep = (...reasons: KeepReason[]) => ({ reasons, signal: null });
  if (reading.marketData !== 'read' && reading.marketData !== 'unlisted') return keep('no-market-data');
  if (!market) return keep('record-not-read');
  if (nowMs - market.readAt >= MARKET_RECORD.gateEvidenceCacheMs || nowMs - reading.fetchedAt >= MARKET_RECORD.gateEvidenceCacheMs) return keep('record-stale');
  const price = reading.marketData === 'read' ? reading.price : null;
  const stamp = price?.lastTradeAt ?? null;
  const quietFrom = Math.floor(nowMs / 1000) - THRESHOLDS.gateQuietDays * DAY;
  const { record } = market;
  switch (record.state) {
    case 'unavailable':
      return keep('record-unavailable');
    case 'limit':
      return keep('run-limit');
    case 'unreadable':
      return keep('pools-unreadable');
    case 'too-many-pools':
      return keep('too-many-pools');
    case 'no-pool':
      // A price beside "no pool" is CoinGecko contradicting itself.
      return price ? keep('answers-disagree') : { reasons: [], signal: 'no-pool' };
    case 'read': {
      const { facts, pools } = record;
      const reasons: KeepReason[] = [];
      if (pools.more || pools.listed > MARKET_RECORD.maxPoolsForGate) reasons.push('too-many-pools');
      else if (pools.checked < pools.listed || pools.listed === 0) reasons.push('pools-unread');
      if (facts.partial) reasons.push('page-missing');
      const today = Math.floor(nowMs / 1000 / DAY) * DAY;
      // The newest page of a pool reaches back past ninety days (up to 183 traded days, or its whole history), so this is seen.
      const within = (days: number) => facts.lastMeaningfulDay !== null && facts.lastMeaningfulDay >= today - (days - 1) * DAY;
      if (within(THRESHOLDS.windowDays)) reasons.push('traded-recently');
      else if (within(THRESHOLDS.gateQuietDays)) reasons.push('fading');
      if (stamp === null) reasons.push('no-stamp');
      else if (stamp >= quietFrom) reasons.push('stamp-recent');
      // A stamp with no candle to explain it, or two days past the newest, is trading that was not read.
      if (stamp !== null && (facts.lastTrade === null ? true : Math.floor(stamp / DAY) * DAY >= facts.lastTrade + 2 * DAY)) reasons.push(facts.lastTrade === null ? 'answers-disagree' : 'trading-elsewhere');
      return { reasons, signal: reasons.length === 0 ? 'quiet-pools' : null };
    }
  }
}

export function evaluateBurn(input: GateInput): GateVerdict {
  const { holding, ownerKind, readAt, quote, market, nowMs } = input;
  const { reading } = holding;
  const cg = marketSignal(input);
  const found = [...new Set([...accountReasons(holding, ownerKind), ...mintReasons(holding)]), ...(nowMs - readAt >= MARKET_RECORD.gateFreshMs ? (['account-stale'] as const) : []), ...quoteReasons(input), ...cg.reasons];
  // The check stops at the first thing that keeps a token: what was then never asked is not a reason of its own.
  const decided = found.filter((r) => r !== 'not-asked' && r !== 'record-not-read');
  const reasons = decided.length > 0 ? decided : found;
  const read = market?.record.state === 'read' ? market.record : null;
  const valueUsd = holding.listedValueUsd ?? holding.oldValueUsd;
  const quotedAt = quote?.result.kind === 'noQuote' || quote?.result.kind === 'ok' ? quote.result.quotedAt : null;
  const about = {
    mint: holding.mint,
    quote,
    evidence: {
      signal: cg.signal,
      quotedAt,
      pools: read ? { listed: read.pools.listed, checked: read.pools.checked } : null,
      lastTrade: read?.facts.lastTrade ?? null,
      lastMeaningfulDay: read?.facts.lastMeaningfulDay ?? null,
      stamp: reading.marketData === 'read' ? (reading.price?.lastTradeAt ?? null) : null,
    },
    consent: { mint: holding.mint, valueUsd, typed: valueUsd === null || !lt(valueUsd, TYPED_FROM), symbol: reading.marketData === 'read' ? reading.token.symbol : null },
  };
  // Both signals, stated here once more: nothing above may leave the list empty without them.
  const proven = reasons.length === 0 && cg.signal !== null && quote !== null && quoteAllowsBurn(quote.result, holding.marketData) && quotedAt !== null;
  if (!proven || !market || reading.marketData === 'unchecked' || holding.decimals === null) return { ...about, kind: 'keep', reasons: reasons.length > 0 ? reasons : ['record-not-read'] };
  const decimals = holding.decimals;
  // Stale as soon as the older of the quote and the account reading is, and never outliving CoinGecko's evidence.
  const expiresAt = Math.min(Math.min(quotedAt, readAt) + MARKET_RECORD.gateFreshMs, Math.min(market.readAt, reading.fetchedAt) + MARKET_RECORD.gateEvidenceCacheMs);
  const ask = { typed: about.consent.typed, symbol: about.consent.symbol };
  const approvals = holding.accounts.map((a) => createGateApproved({ account: a.address as Address, mint: holding.mint, rawAmount: a.amount as NonNullable<typeof a.amount>, decimals, program: a.program, expiresAt, ask }));
  return { ...about, kind: 'eligible', approvals };
}
