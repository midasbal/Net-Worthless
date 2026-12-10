// R2.3: the Reality screen's numbers from what is already read (planning/R23_DESIGN.md). Pure: no network, exact decimals, no
// rounding until something is shown. A number that cannot be computed is null with the reason, never a placeholder.
import { decodeBase58, type Mint } from './address';
import { analyzeAccount } from './closability';
import { PRICE_IMPACT_CONFIRM_BPS, THRESHOLDS } from './constants';
import type { QuoteResult } from './domain';
import { holdingsOf, valueHolding, UNCHECKED, type MarketReading, type ValuedHolding, poolMoney } from './market';
import { add, div, floorTo, formatDecimal, fromBaseUnits, fromInteger, isZero, lt, mul, parseDecimal, roundHalfUp, sub, sum, ZERO, type Decimal } from './money';
import { effectiveQuote, lamportsUsd, movableAccounts, notQuotable, saleNotHere } from './sellable';
import type { UntrustedText } from './untrusted-text';
import type { WalletReading } from './wallet-reading';
import { NO_TOTAL, SOL_PRICE_DIFFERS } from './copy/app';

export interface AggregateInput {
  /** The wallet as read from the chain; null when it could not be read. A truncated read makes every total incomplete. */
  readonly reading: Pick<WalletReading, 'accounts' | 'pages'> | null;
  readonly readings: ReadonlyMap<string, MarketReading>;
  /** The scheduler's results so far; a holding not in it is still to be asked. */
  readonly quotes: ReadonlyMap<string, QuoteResult>;
  readonly solUsd: Decimal | null;
  readonly coingeckoUnavailable: boolean;
  readonly nowMs: number;
}

/** Facts that go with a gap. They are not its cause, and the screen must not say they are. */
export type GapMark = 'thin-pool' | 'stale-price' | 'price-impact';

export interface Named {
  readonly mint: Mint;
  readonly name: UntrustedText | null;
  readonly symbol: UntrustedText | null;
}

export interface GapRow extends Named {
  readonly listedUsd: Decimal;
  readonly sellableUsd: Decimal;
  readonly gapUsd: Decimal;
  readonly outcome: 'sells' | 'no-quote' | 'not-at-once' | 'cannot-move';
  readonly facts: {
    /** CoinGecko. */
    /** The money on the other side of the pool behind the price (`poolMoney`). */
    readonly poolMoneyUsd: Decimal | null;
    readonly volume24hUsd: Decimal | null;
    readonly lastTradeAt: number | null;
    /** Jupiter. */
    readonly priceImpact: Decimal | null;
  };
  readonly marks: readonly GapMark[];
}

export interface Gap {
  /** What could be sold of the holdings CoinGecko lists (never of others). */
  readonly sellableOfListedUsd: Decimal;
  /** X less that, split exactly: */
  readonly totalUsd: Decimal;
  readonly belowListedUsd: Decimal;
  readonly cannotSellUsd: Decimal;
  readonly smallerSalesUsd: Decimal;
  readonly notYetKnownUsd: Decimal;
  readonly rows: readonly GapRow[];
  /** How much of the rows' gap sits on rows carrying each mark, largest first. A row can carry several. */
  readonly marks: readonly { readonly mark: GapMark; readonly usd: Decimal; readonly count: number }[];
}

export interface Counted {
  readonly count: number;
  /** What CoinGecko lists them at; zero for those it does not. */
  readonly listedUsd: Decimal;
}

export interface Valuation {
  readonly listed: { readonly usd: Decimal | null; readonly count: number; readonly complete: boolean; readonly why: string | null };
  readonly couldSell: {
    readonly usd: Decimal | null;
    readonly lamports: bigint;
    readonly count: number;
    /** Of it, sales of holdings CoinGecko does not list at a current price: not comparable with `listed`. */
    readonly beyondListedUsd: Decimal | null;
    /** Counted, though this app does not offer the sale. */
    readonly notOfferedHere: { readonly count: number; readonly usd: Decimal | null };
    readonly approximate: number;
    /** The oldest and newest quote counted. */
    readonly quotedBetween: readonly [number, number] | null;
    readonly complete: boolean;
    readonly why: string | null;
  };
  readonly cannotSell: { readonly usd: Decimal | null; readonly count: number; readonly complete: boolean };
  readonly smallerSales: Counted;
  readonly oldPrices: {
    readonly usd: Decimal;
    readonly count: number;
    /** Every old-priced holding, largest first. */
    readonly ranked: readonly Mint[];
    readonly largest: (Named & { readonly usd: Decimal; readonly lastTradeAt: number | null; readonly poolMoneyUsd: Decimal | null }) | null;
  };
  readonly notCounted: {
    readonly dust: Counted;
    readonly emptyPool: Counted;
    readonly pending: Counted;
    readonly errors: Counted;
    /** Unlisted tokens other than collectibles. */
    readonly unlisted: number;
    /** Unlisted collectibles: nothing was asked about them. */
    readonly collectibles: number;
    readonly unreadable: number;
    readonly unchecked: number;
    readonly noPrice: number;
    /** Token accounts the chain answer for which could not be read: what they hold is unknown. */
    readonly unreadableAccounts: number;
  };
  readonly rent: { readonly lamports: bigint; readonly accounts: number; readonly usd: Decimal | null };
  readonly progress: { readonly asked: number; readonly done: number; readonly complete: boolean };
  readonly health: { readonly coingecko: 'ok' | 'partial' | 'unavailable'; readonly jupiter: 'ok' | 'checking' | 'errors'; readonly rpc: 'ok' | 'truncated' | 'failed' };
  readonly gap: Gap | null;
  /**
   * Set when the SOL price Jupiter's quotes imply differs from CoinGecko's by more than 2 %: the dollar figures of sales are then
   * approximate, and `text` says so. Nothing else changes (R-N1). Null when they agree, when there is nothing to compare, and in fallback.
   */
  readonly solCheck: { readonly differsBy: Decimal; readonly text: string } | null;
}

const SOL_CHECK = div(fromInteger(BigInt(THRESHOLDS.solCheckBps)), fromInteger(10_000n));

/** The middle of the SOL prices Jupiter's quotes imply, compared with CoinGecko's: by how much they differ, when it is more than the threshold. */
function solCheckOf(implied: readonly Decimal[], solUsd: Decimal | null): Valuation['solCheck'] {
  if (!solUsd || implied.length === 0) return null;
  const middle = [...implied].sort((a, b) => a.cmp(b))[Math.floor((implied.length - 1) / 2)]!;
  const off = sub(div(middle, solUsd), fromInteger(1n));
  const differsBy = lt(off, ZERO) ? sub(ZERO, off) : off;
  return differsBy.gt(SOL_CHECK) ? { differsBy, text: SOL_PRICE_DIFFERS(formatDecimal(mul(differsBy, fromInteger(100n)), { places: 1, rounding: 'half-up' })) } : null;
}

const GAP_FLOOR = parseDecimal(THRESHOLDS.dustUsd);
const IMPACT_AT = parseDecimal(String(-PRICE_IMPACT_CONFIRM_BPS / 10_000));
const DAY_SECONDS = 86_400;

/** Lower address in byte order (SPEC 8.5's last tie-break). */
function byAddress(a: string, b: string): number {
  const [x, y] = [decodeBase58(a), decodeBase58(b)];
  for (let i = 0; x && y && i < x.length; i += 1) if (x[i] !== y[i]) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}

const named = (h: ValuedHolding): Named => ({ mint: h.mint, name: h.reading.marketData === 'read' ? h.reading.token.name : null, symbol: h.reading.marketData === 'read' ? h.reading.token.symbol : null });

/** A sale under 3 % below listed is ordinary: no mark is put on it (SPEC 4.2's evidence rule). */
export const ordinaryGap = (row: Pick<GapRow, 'outcome' | 'gapUsd' | 'listedUsd'>): boolean => row.outcome === 'sells' && lt(mul(row.gapUsd, fromInteger(10_000n)), mul(row.listedUsd, fromInteger(BigInt(THRESHOLDS.evidenceGapBps))));

function marksOf(facts: GapRow['facts'], listedUsd: Decimal, nowMs: number): GapMark[] {
  const marks: GapMark[] = [];
  // Over a tenth of the SOL, USDC or USDT in the pool behind the price.
  if (facts.poolMoneyUsd && lt(facts.poolMoneyUsd, mul(listedUsd, fromInteger(10n)))) marks.push('thin-pool');
  if ((facts.volume24hUsd && isZero(facts.volume24hUsd)) || (facts.lastTradeAt !== null && nowMs / 1000 - facts.lastTradeAt > DAY_SECONDS)) marks.push('stale-price');
  if (facts.priceImpact && facts.priceImpact.lte(IMPACT_AT)) marks.push('price-impact');
  return marks;
}

const NOTHING: Valuation = {
  listed: { usd: null, count: 0, complete: false, why: NO_TOTAL.rpc },
  couldSell: { usd: null, lamports: 0n, count: 0, beyondListedUsd: null, notOfferedHere: { count: 0, usd: null }, approximate: 0, quotedBetween: null, complete: false, why: NO_TOTAL.rpc },
  cannotSell: { usd: null, count: 0, complete: false },
  smallerSales: { count: 0, listedUsd: ZERO },
  oldPrices: { usd: ZERO, count: 0, ranked: [], largest: null },
  notCounted: { dust: { count: 0, listedUsd: ZERO }, emptyPool: { count: 0, listedUsd: ZERO }, pending: { count: 0, listedUsd: ZERO }, errors: { count: 0, listedUsd: ZERO }, unlisted: 0, collectibles: 0, unreadable: 0, unchecked: 0, noPrice: 0, unreadableAccounts: 0 },
  rent: { lamports: 0n, accounts: 0, usd: null },
  progress: { asked: 0, done: 0, complete: false },
  health: { coingecko: 'ok', jupiter: 'ok', rpc: 'failed' },
  gap: null,
  solCheck: null,
};

export function aggregate(input: AggregateInput): Valuation {
  const { solUsd } = input;
  if (input.reading === null) return NOTHING;
  const { accounts, pages } = input.reading;
  const wholeWallet = pages.every((p) => !p.truncated);
  const holdings = holdingsOf(accounts).map((h) => valueHolding(h, input.readings.get(h.mint) ?? UNCHECKED));
  const inSol = (value: bigint) => (solUsd ? lamportsUsd(value, solUsd) : null);

  const tally = () => ({ count: 0, listedUsd: ZERO });
  const note = (into: { count: number; listedUsd: Decimal }, value: Decimal) => {
    into.count += 1;
    into.listedUsd = add(into.listedUsd, value);
  };
  const dust = tally();
  const emptyPool = tally();
  const pending = tally();
  const errors = tally();
  const smaller = tally();
  const cannot = tally();
  let listed = ZERO;
  let listedCount = 0;
  let quotedListed = ZERO;
  let unknown = ZERO;
  let lamports = 0n;
  let ofListedLamports = 0n;
  let sold = 0;
  let notOffered = { count: 0, lamports: 0n };
  let approximate = 0;
  let asked = 0;
  const times: number[] = [];
  const implied: Decimal[] = [];
  const rows: GapRow[] = [];
  const old: { holding: ValuedHolding; usd: Decimal }[] = [];
  const marketCounts = { unlisted: 0, unreadable: 0, unchecked: 0, noPrice: 0 };
  let collectibles = 0;

  for (const holding of holdings) {
    const { reading } = holding;
    if (notQuotable(holding) === 'collectible') collectibles += 1;
    else if (reading.marketData !== 'read') marketCounts[reading.marketData] += 1;
    else if (!reading.price || holding.decimals === null) marketCounts.noPrice += 1;
    if (holding.oldValueUsd) old.push({ holding, usd: holding.oldValueUsd });

    const movable = movableAccounts(holding);
    const movableRaw = movable.reduce((total, a) => total + (a.amount ?? 0n), 0n);
    const current = holding.listedValueUsd !== null && reading.marketData === 'read' && reading.price !== null && holding.decimals !== null;
    const valueOf = (raw: bigint): Decimal => (current && reading.marketData === 'read' && reading.price && holding.decimals !== null ? mul(fromBaseUnits(raw, holding.decimals), reading.price.usd) : ZERO);
    const movableListed = valueOf(movableRaw);
    const stuckListed = valueOf(holding.raw - movableRaw);
    if (holding.listedValueUsd) {
      listed = add(listed, holding.listedValueUsd);
      listedCount += 1;
    }

    const quote = effectiveQuote(holding, input.quotes);
    let noQuoteListed = stuckListed;
    let sellable = 0n;
    let outcome: GapRow['outcome'] | null = null;
    if (quote.kind !== 'skipped') asked += 1;
    switch (quote.kind) {
      case 'ok': {
        sellable = quote.sellable;
        if (quote.impliedSolUsd) implied.push(quote.impliedSolUsd);
        outcome = 'sells';
        sold += 1;
        lamports += quote.sellable;
        times.push(quote.quotedAt);
        if (quote.approximate) approximate += 1;
        if (saleNotHere(movable) !== null) notOffered = { count: notOffered.count + 1, lamports: notOffered.lamports + quote.sellable };
        if (current) {
          ofListedLamports += quote.sellable;
          quotedListed = add(quotedListed, movableListed);
        }
        break;
      }
      case 'noQuote':
        outcome = quote.scope === 'atAnySize' ? 'no-quote' : 'not-at-once';
        if (quote.scope === 'atAnySize') noQuoteListed = add(noQuoteListed, movableListed);
        else if (current) note(smaller, movableListed);
        break;
      case 'pending':
        note(pending, movableListed);
        unknown = add(unknown, movableListed);
        break;
      case 'error':
        note(errors, movableListed);
        unknown = add(unknown, movableListed);
        break;
      case 'skipped':
        if (quote.reason === 'cannot-move') outcome = 'cannot-move';
        else {
          if (quote.reason === 'dust') note(dust, movableListed);
          if (quote.reason === 'zero-reserve') note(emptyPool, movableListed);
          unknown = add(unknown, movableListed);
        }
    }
    if (!isZero(noQuoteListed)) note(cannot, noQuoteListed);

    // A gap is claimed only where the outcome is known.
    const sellableUsd = inSol(sellable);
    if (current && outcome && sellableUsd && holding.listedValueUsd && reading.marketData === 'read') {
      const gapUsd = sub(holding.listedValueUsd, sellableUsd);
      if (gapUsd.gt(GAP_FLOOR)) {
        const facts = { poolMoneyUsd: poolMoney(reading.token)?.usd ?? null, volume24hUsd: reading.token.volume24hUsd, lastTradeAt: reading.price?.lastTradeAt ?? null, priceImpact: quote.kind === 'ok' ? quote.priceImpact : null };
        rows.push({ ...named(holding), listedUsd: holding.listedValueUsd, sellableUsd, gapUsd, outcome, facts, marks: ordinaryGap({ outcome, gapUsd, listedUsd: holding.listedValueUsd }) ? [] : marksOf(facts, holding.listedValueUsd, input.nowMs) });
      }
    }
  }

  rows.sort((a, b) => b.gapUsd.cmp(a.gapUsd) || b.listedUsd.cmp(a.listedUsd) || byAddress(a.mint, b.mint));
  old.sort((a, b) => b.usd.cmp(a.usd) || byAddress(a.holding.mint, b.holding.mint));
  const largest = old[0];

  const closable = accounts.filter((a) => a.lamports !== null && analyzeAccount(a).closability.kind === 'close' && a.amount === 0n);
  const rent = closable.reduce((total, a) => total + (a.lamports ?? 0n), 0n);

  const done = asked - pending.count;
  const complete = pending.count === 0 && errors.count === 0 && wholeWallet;
  // Asked, and not one answer: there is no number, not a zero.
  const noAnswer = asked > 0 && errors.count === asked;
  const nothingKnown = input.coingeckoUnavailable && holdings.length > 0 && marketCounts.unchecked === holdings.length;
  const coingecko = input.coingeckoUnavailable ? 'unavailable' : marketCounts.unchecked > 0 ? 'partial' : 'ok';
  const sellableOfListed = inSol(ofListedLamports);
  const marks = (['thin-pool', 'stale-price', 'price-impact'] as const)
    .map((mark) => ({ mark, usd: sum(rows.filter((r) => r.marks.includes(mark)).map((r) => r.gapUsd)), count: rows.filter((r) => r.marks.includes(mark)).length }))
    .filter((m) => m.count > 0)
    .sort((a, b) => b.usd.cmp(a.usd));

  return {
    listed: { usd: nothingKnown ? null : listed, count: listedCount, complete: coingecko === 'ok' && wholeWallet, why: nothingKnown ? NO_TOTAL.coingecko : null },
    couldSell: {
      usd: noAnswer ? null : inSol(lamports),
      lamports,
      count: sold,
      beyondListedUsd: inSol(lamports - ofListedLamports),
      notOfferedHere: { count: notOffered.count, usd: inSol(notOffered.lamports) },
      approximate,
      quotedBetween: times.length > 0 ? [Math.min(...times), Math.max(...times)] : null,
      complete,
      why: noAnswer ? NO_TOTAL.jupiter : solUsd ? null : NO_TOTAL.sol,
    },
    cannotSell: { usd: nothingKnown ? null : cannot.listedUsd, count: cannot.count, complete: complete && coingecko === 'ok' },
    smallerSales: smaller,
    oldPrices: {
      usd: sum(old.map((o) => o.usd)),
      count: old.length,
      ranked: old.map((o) => o.holding.mint),
      largest: largest && largest.holding.reading.marketData === 'read' ? { ...named(largest.holding), usd: largest.usd, lastTradeAt: largest.holding.reading.price?.lastTradeAt ?? null, poolMoneyUsd: poolMoney(largest.holding.reading.token)?.usd ?? null } : null,
    },
    notCounted: { dust, emptyPool, pending, errors, ...marketCounts, collectibles, unreadableAccounts: accounts.filter((a) => a.condition.kind === 'unreadable').length },
    rent: { lamports: rent, accounts: closable.length, usd: inSol(rent) },
    progress: { asked, done, complete },
    health: { coingecko, jupiter: pending.count > 0 ? 'checking' : errors.count > 0 ? 'errors' : 'ok', rpc: wholeWallet ? 'ok' : 'truncated' },
    gap:
      sellableOfListed && !nothingKnown
        ? {
            sellableOfListedUsd: sellableOfListed,
            totalUsd: sub(listed, sellableOfListed),
            belowListedUsd: sub(quotedListed, sellableOfListed),
            cannotSellUsd: cannot.listedUsd,
            smallerSalesUsd: smaller.listedUsd,
            notYetKnownUsd: unknown,
            rows,
            marks,
          }
        : null,
    // In fallback both prices are Jupiter's: nothing to check.
    solCheck: input.coingeckoUnavailable ? null : solCheckOf(implied, solUsd),
  };
}

/** For display (SPEC X1): what a user could get or take back is rounded down; listed values, old values and gaps half-up. */
export const shownUsd = (value: Decimal, kind: 'could-get' | 'listed-or-gap'): string => (kind === 'could-get' ? floorTo(value, 2) : roundHalfUp(value, 2)).toFixed(2);

/** A gap as a share of the listed value, in percent, half-up to one place; null with nothing listed. */
export const shownGapPercent = (gap: Decimal, listed: Decimal): string | null => (isZero(listed) ? null : roundHalfUp(mul(div(gap, listed), fromInteger(100n)), 1).toFixed(1));
