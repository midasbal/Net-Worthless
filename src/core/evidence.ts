// R2.6: the evidence line of a holding (planning/R26_DESIGN.md). A catalogue of named facts with typed inputs from CoinGecko,
// Jupiter and the chain; the words come only from `copy/evidence`, the numbers only through `money`. Facts, never causes.
import { isAddress, shortAddress } from './address';
import { ordinaryGap } from './aggregate';
import type { ClassifiedHolding } from './classify';
import type { TransferBlock } from './closability';
import { KEEP_TEXT } from './copy/accounts';
import { poolMoney, type PoolMoney } from './market';
import { BLOCKED_NOTE, COLLECTIBLE_ROW, EVIDENCE, LINK_LABEL } from './copy/evidence';
import { REFERENCE_PRICE_IDS } from './constants';
import { linkTo, type LinkKind, type LinkTarget } from './links';
import type { Listing } from './listings';
import { div, formatDecimal, formatUsd, fromBaseUnits, fromInteger, isZero, lt, mul, parseDecimal, sub, ZERO, type Decimal } from './money';
import { lamportsUsd, movableAccounts } from './sellable';
import type { Authority, InfoReading } from './token-info';

export type AuthorityFrom = 'agreed' | 'chain-unreported' | 'chain-disagrees' | 'coingecko' | 'nobody';

/** The facts, each with the link that lets a reader check it, when it has a target (the screen calls `linkTo` on it). */
export type FactInput = FactBody & { readonly link?: LinkTarget };

type FactBody =
  /** The money on the other side of the pool behind the price (`poolMoney`). */
  | { readonly id: 'pool-money'; readonly money: PoolMoney }
  | { readonly id: 'volume-24h'; readonly usd: Decimal }
  | { readonly id: 'last-trade'; readonly days: number }
  | { readonly id: 'old-price'; readonly usd: Decimal; readonly days: number | null }
  | { readonly id: 'not-listed' | 'unreadable' | 'unchecked' | 'no-quote' | 'transfer-fee' | 'empty-pool' | 'not-asked' | 'dust' | 'collectible' | 'waiting' | 'quote-error' | 'permanent-delegate' | 'no-token-info' | 'reference-price' | 'pool-pair' }
  /** An approval on one account: this address may move up to this much of the token out of it (the smaller of the approval and the balance). */
  | { readonly id: 'account-delegate'; readonly delegate: string; readonly amount: string }
  /** Jupiter's own valuation of the amount it quoted, beside a gap: a second price, never a total. */
  | { readonly id: 'jupiter-value'; readonly usd: Decimal }
  /** CoinGecko lists this very mint as a coin, under this name. */
  | { readonly id: 'listed-coin'; readonly name: string }
  /** CoinGecko lists another mint under this token's symbol and name. */
  | { readonly id: 'other-listing'; readonly name: string; readonly symbol: string; readonly mint: string }
  | { readonly id: 'not-at-once'; readonly part: { readonly percent: Decimal; readonly usd: Decimal | null } | null }
  /** Jupiter's signed fraction: negative is less than market value. */
  | { readonly id: 'price-impact'; readonly fraction: Decimal }
  /** The sentence is ours (`SALE_NOT_HERE`). */
  | { readonly id: 'not-offered'; readonly sentence: string }
  | { readonly id: 'blocked'; readonly block: TransferBlock }
  | { readonly id: 'top-10'; readonly percent: Decimal; readonly days: number | null }
  | { readonly id: 'holders'; readonly count: number; readonly days: number | null }
  | { readonly id: 'gt-score'; readonly score: number }
  | { readonly id: 'authority'; readonly which: 'mint' | 'freeze'; readonly value: Authority; readonly from: AuthorityFrom; readonly reported?: 'yes' | 'no' };

export type FactId = FactInput['id'];
export type FactSource = 'coingecko' | 'jupiter' | 'chain' | 'app';

export interface FactLink extends LinkTarget {
  /** Where it goes, in words (`copy/evidence`). */
  readonly label: string;
}

export interface Fact {
  readonly id: FactId;
  readonly source: FactSource;
  readonly text: string;
  /** Present only when its target validates: a pool address, a coin id. The screen's `href` is `linkTo(link.kind, link.target)`. */
  readonly link?: FactLink;
}

const percent = (value: Decimal, places = 1) => formatDecimal(value, { places, rounding: 'half-up', trim: true });
const HUNDRED = fromInteger(100n);

function worded(f: FactInput): [FactSource, string] {
  switch (f.id) {
    case 'pool-money':
      return ['coingecko', EVIDENCE.poolMoney(formatUsd(f.money.usd, 'half-up'), f.money.asset)];
    case 'volume-24h':
      return ['coingecko', EVIDENCE.volume24h(formatUsd(f.usd, 'half-up'))];
    case 'last-trade':
      return ['coingecko', EVIDENCE.lastTrade(f.days)];
    case 'old-price':
      return ['coingecko', EVIDENCE.oldPrice(formatUsd(f.usd, 'half-up'), f.days)];
    case 'not-listed':
      return ['coingecko', EVIDENCE.notListed];
    case 'unreadable':
      return ['coingecko', EVIDENCE.unreadable];
    case 'unchecked':
      return ['coingecko', EVIDENCE.unchecked];
    case 'listed-coin':
      return ['coingecko', EVIDENCE.listedCoin(f.name)];
    case 'other-listing':
      return ['coingecko', EVIDENCE.otherListing(f.name, f.symbol.toUpperCase(), shortAddress(f.mint))];
    case 'pool-pair':
      return ['coingecko', EVIDENCE.poolPair];
    case 'reference-price':
      return ['coingecko', EVIDENCE.referencePrice];
    case 'empty-pool':
      return ['coingecko', EVIDENCE.emptyPool];
    case 'no-quote':
      return ['jupiter', EVIDENCE.noQuote];
    case 'not-at-once':
      // What could be had is rounded down.
      return ['jupiter', f.part ? EVIDENCE.notAtOncePart(formatDecimal(f.part.percent, { places: 0, rounding: 'down' }), f.part.usd && formatUsd(f.part.usd, 'down')) : EVIDENCE.notAtOnce];
    case 'jupiter-value':
      return ['jupiter', EVIDENCE.jupiterValue(formatUsd(f.usd, 'half-up'))];
    case 'price-impact':
      return ['jupiter', EVIDENCE.priceImpact(percent(mul(sub(ZERO, f.fraction), HUNDRED)))];
    case 'waiting':
      return ['jupiter', EVIDENCE.waiting];
    case 'quote-error':
      return ['jupiter', EVIDENCE.quoteError];
    case 'transfer-fee':
      return ['chain', EVIDENCE.transferFee];
    case 'blocked':
      return ['chain', f.block === 'frozen' ? EVIDENCE.frozen : f.block === 'paused' ? EVIDENCE.paused : EVIDENCE.nonTransferable];
    case 'account-delegate':
      return ['chain', EVIDENCE.accountDelegate(shortAddress(f.delegate), f.amount)];
    case 'permanent-delegate':
      return ['chain', EVIDENCE.permanentDelegate];
    case 'not-offered':
      return ['app', f.sentence];
    case 'not-asked':
      return ['app', EVIDENCE.notAskedUnlisted];
    case 'dust':
      return ['app', EVIDENCE.dust];
    case 'collectible':
      return ['app', COLLECTIBLE_ROW];
    case 'top-10':
      return ['coingecko', EVIDENCE.top10(percent(f.percent), f.days)];
    case 'holders':
      return ['coingecko', EVIDENCE.holders(formatDecimal(fromInteger(BigInt(f.count)), { places: 0, rounding: 'down' }), f.days)];
    case 'gt-score':
      return ['coingecko', EVIDENCE.gtScore(f.score.toFixed(0))];
    case 'no-token-info':
      return ['coingecko', EVIDENCE.noTokenInfo];
    case 'authority': {
      const words = EVIDENCE.authority;
      const name = words[f.which];
      if (f.from === 'agreed') return ['coingecko', words.plain(name, f.value)];
      if (f.from === 'chain-unreported') return ['chain', words.fromChain(name, f.value)];
      if (f.from === 'chain-disagrees') return ['chain', words.disagrees(name, f.value, f.reported ?? 'unknown')];
      if (f.from === 'coingecko') return ['coingecko', words.fromCoinGecko(name, f.value)];
      return ['app', words.unknown(name)];
    }
  }
}

export function renderFact(input: FactInput): Fact {
  const [source, text] = worded(input);
  const { link } = input;
  return { id: input.id, source, text, ...(link && linkTo(link.kind, link.target) !== null ? { link: { kind: link.kind, target: link.target, label: LINK_LABEL[link.kind as Exclude<LinkKind, never>] } } : {}) };
}

/**
 * One authority, from the chain and from CoinGecko's token information. The chain's answer wins; what CoinGecko did not report is
 * said to be so; with neither, it is unknown, never "no".
 */
export function authorityFact(which: 'mint' | 'freeze', chain: boolean | null, reported: Authority): FactInput {
  if (chain === null) return { id: 'authority', which, value: reported, from: reported === 'unknown' ? 'nobody' : 'coingecko' };
  const value = chain ? 'yes' : 'no';
  if (reported === 'unknown') return { id: 'authority', which, value, from: 'chain-unreported' };
  return reported === value ? { id: 'authority', which, value, from: 'agreed' } : { id: 'authority', which, value, from: 'chain-disagrees', reported };
}

export interface Evidence {
  /** What was measured. Empty only for a holding that sells within 3 % of what CoinGecko lists. */
  readonly line: readonly Fact[];
  /** Shown under `RISK_LABEL`; never a reason for anything (SPEC 4.2). */
  readonly risk: readonly Fact[];
  /** About the account: rent that cannot come back; on a Blocked row, whether burning is possible. */
  readonly notes: readonly string[];
}

export interface EvidenceInput {
  readonly holding: ClassifiedHolding;
  readonly solUsd: Decimal | null;
  /** The token information asked for this holding; undefined when it was not asked about. */
  readonly info: InfoReading | undefined;
  /** What CoinGecko's list of coins says of this mint; undefined when it was not asked or is not ready (nothing is shown then). */
  readonly listing?: Listing | undefined;
  readonly nowMs: number;
}

const DAY_MS = 86_400_000;
const daysSince = (thenMs: number, nowMs: number) => Math.max(0, Math.floor((nowMs - thenMs) / DAY_MS));
const IMPACT_FROM = parseDecimal('-0.01');

/** Sells, and within 3 % of what CoinGecko lists: the one kind of row that owes no line. */
function isPlain({ holding, solUsd }: EvidenceInput): boolean {
  const { status, quote, listedValueUsd } = holding;
  if (status !== 'Sellable' || quote.kind !== 'ok' || !listedValueUsd || !solUsd) return false;
  return ordinaryGap({ outcome: 'sells', gapUsd: sub(listedValueUsd, lamportsUsd(quote.sellable, solUsd)), listedUsd: listedValueUsd });
}

function marketFacts({ holding, nowMs }: EvidenceInput): FactInput[] {
  const { reading } = holding;
  if (reading.marketData !== 'read') return [{ id: reading.marketData === 'unlisted' ? 'not-listed' : reading.marketData }];
  const { token, price } = reading;
  const facts: FactInput[] = [];
  const days = price && price.lastTradeAt !== null ? daysSince(price.lastTradeAt * 1000, nowMs) : null;
  if (holding.oldValueUsd) facts.push({ id: 'old-price', usd: holding.oldValueUsd, days });
  // The empty-pool sentence already says there is no reserve.
  const money = poolMoney(token);
  const pool: LinkTarget | undefined = token.topPools[0] ? { kind: 'pool', target: token.topPools[0].address } : undefined;
  if (money && holding.why !== 'empty-pool') facts.push({ id: 'pool-money', money, ...(pool ? { link: pool } : {}) });
  // The other side is a token: its value is its own price's, so there is no money figure to give.
  else if (!money && token.topPools[0]?.otherSide === 'token' && holding.why !== 'empty-pool') facts.push({ id: 'pool-pair', ...(pool ? { link: pool } : {}) });
  if (token.volume24hUsd) facts.push({ id: 'volume-24h', usd: token.volume24hUsd });
  if (!holding.oldValueUsd && days !== null) facts.push({ id: 'last-trade', days });
  return facts;
}

function quoteFacts({ holding, solUsd }: EvidenceInput): FactInput[] {
  const { quote, why, status } = holding;
  if (status === 'Dust') return [{ id: 'dust' }];
  if (why === 'unlisted') return [{ id: 'not-asked' }];
  if (why === 'empty-pool') return [{ id: 'empty-pool' }];
  if (quote.kind === 'pending') return [{ id: 'waiting' }];
  if (quote.kind === 'error') return [{ id: 'quote-error' }];
  if (quote.kind === 'ok') {
    // Only here, on a row that owes a line, which for a sale means a gap of 3 % or more; and only with a listed value to set it by.
    const valued: FactInput[] = holding.listedValueUsd && solUsd && quote.inputValueUsd ? [{ id: 'jupiter-value', usd: quote.inputValueUsd }] : [];
    return [...valued, ...(quote.priceImpact && !lt(IMPACT_FROM, quote.priceImpact) ? [{ id: 'price-impact', fraction: quote.priceImpact } as const] : [])];
  }
  if (quote.kind !== 'noQuote') return [];
  if (quote.scope === 'atAnySize') return [{ id: 'no-quote' }];
  const movable = movableAccounts(holding).reduce((total, a) => total + (a.amount ?? 0n), 0n);
  const decimals = holding.decimals ?? 0;
  const whole = fromBaseUnits(movable, decimals);
  if (!quote.part || isZero(whole)) return [{ id: 'not-at-once', part: null }];
  const share = mul(div(fromBaseUnits(quote.part.amount, decimals), whole), HUNDRED);
  return [{ id: 'not-at-once', part: { percent: share, usd: solUsd ? lamportsUsd(quote.part.sellable, solUsd) : null } }];
}

/**
 * Each account that has a balance and an approval for another address: who may move it, and how much (never more than the balance).
 * An empty account has nothing to move (the close review says closing it ends the approval); an address that is not one is no fact.
 */
function approvalFacts({ holding }: EvidenceInput): FactInput[] {
  return holding.accounts.flatMap((a): FactInput[] => {
    const { delegate, delegatedAmount, amount } = a;
    if (delegate === null || !isAddress(delegate) || delegate === a.owner || delegatedAmount === null || delegatedAmount <= 0n || amount === null || amount <= 0n) return [];
    const most = delegatedAmount < amount ? delegatedAmount : amount;
    const shown = a.decimals === null ? `${most} raw units` : formatDecimal(fromBaseUnits(most, a.decimals), { places: a.decimals, rounding: 'down', trim: true });
    return [{ id: 'account-delegate', delegate, amount: shown }];
  });
}

function riskFacts(input: EvidenceInput): FactInput[] {
  const { holding, info, nowMs } = input;
  const first = holding.accounts[0];
  // Two different things, kept apart: an address this account's owner approved, and the issuer's right over every holder's tokens.
  const facts: FactInput[] = [...approvalFacts(input), ...(first.mintExtensions.some((e) => e.kind === 'permanentDelegate' && e.delegate !== null) ? [{ id: 'permanent-delegate' } as const] : [])];
  // Not asked about: nothing may be said about what CoinGecko reports.
  if (!info) return facts;
  const reported = info.state === 'read' ? info.facts : null;
  if (info.state === 'none') facts.push({ id: 'no-token-info' });
  facts.push(authorityFact('mint', first.mintAuthorities?.mint ?? null, reported?.mintAuthority ?? 'unknown'));
  facts.push(authorityFact('freeze', first.mintAuthorities?.freeze ?? null, reported?.freezeAuthority ?? 'unknown'));
  if (!reported) return facts;
  const days = reported.holdersAsOf === null ? null : daysSince(reported.holdersAsOf, nowMs);
  if (reported.top10SharePercent) facts.push({ id: 'top-10', percent: reported.top10SharePercent, days });
  if (reported.holderCount !== null) facts.push({ id: 'holders', count: reported.holderCount, days });
  if (reported.gtScore !== null) facts.push({ id: 'gt-score', score: reported.gtScore });
  return facts;
}

function otherFact({ listing }: EvidenceInput): FactInput[] {
  return listing?.kind === 'other' ? [{ id: 'other-listing', name: listing.name, symbol: listing.symbol, mint: listing.mint, ...(listing.id ? { link: { kind: 'coin', target: listing.id } as const } : {}) }] : [];
}

/** That CoinGecko lists this very mint as a coin: on a row that already owes a line, so a quiet row stays quiet. */
function listedFact({ listing }: EvidenceInput): FactInput[] {
  return listing?.kind === 'listed' && listing.name !== '' ? [{ id: 'listed-coin', name: listing.name, ...(listing.id ? { link: { kind: 'coin', target: listing.id } as const } : {}) }] : [];
}

export function evidenceFor(input: EvidenceInput): Evidence {
  const { holding } = input;
  const beside: FactInput[] = [
    // SOL, wrapped SOL, USDC and USDT are listed at CoinGecko's reference price: on every row, since no other row's source is this.
    ...(holding.reading.marketData === 'read' && holding.reading.price?.source === 'reference' ? [{ id: 'reference-price', link: { kind: 'coin', target: REFERENCE_PRICE_IDS[holding.mint as keyof typeof REFERENCE_PRICE_IDS] ?? '' } } as const] : []),
    // Another mint is the coin CoinGecko lists under this name and symbol: always on the row, since a look-alike can sell at a plain price.
    ...otherFact(input),
    ...holding.transferBlocks.map((block): FactInput => ({ id: 'blocked', block })),
    ...(holding.flags.approximate ? [{ id: 'transfer-fee' } as const] : []),
    ...(holding.flags.saleNotHere ? [{ id: 'not-offered' as const, sentence: holding.flags.saleNotHere }] : []),
  ];
  const line = holding.status === 'Collectible' ? [{ id: 'collectible' } as const] : isPlain(input) ? beside : [...marketFacts(input), ...listedFact(input), ...(holding.status === 'Blocked' ? [] : quoteFacts(input)), ...beside];
  const notes = holding.status === 'Blocked' ? [holding.transferBlocks.includes('non-transferable') ? KEEP_TEXT.nonTransferable : BLOCKED_NOTE] : [];
  return { line: line.map(renderFact), risk: riskFacts(input).map(renderFact), notes: [...notes, ...holding.rentNotes] };
}
