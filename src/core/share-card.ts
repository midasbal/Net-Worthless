// R5.2: what a share card says (SPEC 4.7, 8.5; planning/R52_DESIGN.md). Pure: text and typed fields, no image. It takes what the
// screen's totals take, so the card's numbers are the screen's. One headline sentence, the biggest story by the builder's rule
// (S1, S2 or S5, else S4), and S3 beside it when this session closed accounts. Every figure is rounded down. A card that cannot be
// said truthfully in full is not made: the reason is returned instead.
import { aggregate, type AggregateInput, type GapRow, type Valuation } from './aggregate';
import { classify, type ClassifiedHolding } from './classify';
import { ATTRIBUTION, CANONICAL_ADDRESS, CARD_BANNED_WORDS, THRESHOLDS } from './constants';
import { TAGLINE } from './copy/app';
import { SHARE_CARD_LABELS, SHARE_CARD_WORDING } from './copy/share-card';
import { evidenceFor } from './evidence';
import { formatDecimal, formatUsd, fromBaseUnits, fromInteger, lt, mul, parseDecimal, sub, sum, ZERO, type Decimal } from './money';
import type { Receipt } from './receipt';
import { lamportsUsd, SOL_MINT } from './sellable';

export type Wording = Readonly<Partial<Record<keyof typeof SHARE_CARD_WORDING, string>>>;

export interface CardInput extends AggregateInput {
  /** The wallet shown. */
  readonly owner: string;
  /** The connected wallet's address; null when none is. */
  readonly connected: string | null;
  /** This session's receipt, for S3. */
  readonly receipt: Receipt | null;
  /** The user's "show address" choice; honoured only in the "my" voice. */
  readonly showAddress: boolean;
  /** Where `solUsd` came from: in fallback mode no CoinGecko figure may be shown. */
  readonly solPriceSource: 'coingecko' | 'jupiter';
  readonly wording?: Wording;
}

/** The typed fields of a slot, as SPEC 8.5 names them: raw figures, formatted only into the sentence. */
export type SlotFields =
  /** `saleUsd` is Jupiter's quoted amount, before a token's own transfer fee ("Could sell" is after it); null: refused. */
  | { readonly slot: 'S1'; readonly mint: string; readonly symbol: string; readonly listedUsd: Decimal; readonly reserveUsd: Decimal | null; readonly saleUsd: Decimal | null }
  | { readonly slot: 'S2'; readonly count: number; readonly totalUsd: Decimal }
  | { readonly slot: 'S3'; readonly accounts: number; readonly transactions: number; readonly grossLamports: bigint }
  | { readonly slot: 'S4'; readonly listedUsd: Decimal; readonly saleUsd: Decimal }
  | { readonly slot: 'S5'; readonly count: number; readonly listedUsd: Decimal; readonly mint: string | null; readonly symbol: string | null };

export interface Sentence {
  readonly fields: SlotFields;
  readonly text: string;
}

export type ShareCard =
  | {
      readonly kind: 'card';
      readonly voice: 'mine' | 'this-wallet';
      readonly headline: Sentence | null;
      readonly reclaimed: Sentence | null;
      /** The numbers, in order, already worded. */
      readonly figures: readonly string[];
      /** The day of the oldest quote the card rests on (UTC). */
      readonly date: string;
      readonly tagline: string;
      /** Null in fallback mode, where no CoinGecko data is shown. */
      readonly coingecko: { readonly text: string; readonly url: string } | null;
      readonly jupiter: string;
      readonly canonicalAddress: string;
      /** Whether the screen may offer "show address" at all. */
      readonly addressOffered: boolean;
      readonly address: string | null;
      /** Everything above as text, top to bottom. */
      readonly lines: readonly string[];
    }
  | { readonly kind: 'none'; readonly reason: 'wording-missing' | 'not-read' | 'still-quoting' | 'no-sol-price' | 'nothing-to-say' };

/** An address as a card shortens it: the first and last four characters. */
export const shortAddress = (value: string): string => `${value.slice(0, 4)}…${value.slice(-4)}`;

const STORY_USD = parseDecimal(THRESHOLDS.cardStoryUsd);
const STORY_BPS = fromInteger(BigInt(THRESHOLDS.cardStoryBps));
/** A headline needs a gap of at least $1 and of at least a tenth of the listed value it concerns (SPEC 8.5). */
const isStory = (gap: Decimal, listed: Decimal): boolean => !lt(gap, STORY_USD) && !lt(mul(gap, fromInteger(10_000n)), mul(listed, STORY_BPS));

const usd = (value: Decimal): string => formatUsd(value, 'down');
/** Always four places, so every card has the same form; one token account's deposit is about 0.0020 SOL. */
const solText = (lamports: bigint): string => formatDecimal(fromBaseUnits(lamports, 9), { places: 4, rounding: 'down' });

const SYMBOL = /^[A-Za-z0-9$]{1,10}$/;
const banned = (symbol: string): boolean => CARD_BANNED_WORDS.includes(symbol.replace(/^\$+/, '').toLowerCase());

/**
 * The symbol a card may print for a mint, else the shortened address (decision E): CoinGecko's, plain and short, no judging word,
 * and not shared with another token of the wallet. Only real SOL may be called SOL.
 */
export function cardSymbol(mint: string, holdings: readonly ClassifiedHolding[]): string {
  const symbolOf = (h: ClassifiedHolding): string => (h.reading.marketData === 'read' ? h.reading.token.symbol : '');
  const own = holdings.find((h) => h.mint === mint);
  const symbol = own ? symbolOf(own) : '';
  const same = (other: string) => other.toLowerCase() === symbol.toLowerCase();
  const taken = (same('SOL') && mint !== SOL_MINT) || holdings.some((h) => h.mint !== mint && same(symbolOf(h)));
  return SYMBOL.test(symbol) && !banned(symbol) && !taken ? symbol : shortAddress(mint);
}

/** The builder's sentence with its fields in; null if a field the sentence names has no value (never a placeholder). */
function fill(template: string, fields: Readonly<Record<string, string>>): string | null {
  const text = template.replace(/\{([a-z]+)\}/g, (whole, name: string) => fields[name] ?? whole);
  return /[{}]/.test(text) ? null : text;
}

const complete = (wording: Wording): wording is Required<Wording> =>
  (Object.keys(SHARE_CARD_WORDING) as (keyof typeof SHARE_CARD_WORDING)[]).every((key) => (wording[key] ?? '').trim() !== '');

interface Facts {
  readonly valuation: Valuation;
  readonly holdings: readonly ClassifiedHolding[];
  readonly input: CardInput;
}

/** Jupiter's own figure for a holding that sells, in dollars: what S1's "Jupiter quotes" prints. Null for any other. */
function quotedUsd(holding: ClassifiedHolding, solUsd: Decimal | null): Decimal | null {
  return holding.quote.kind === 'ok' && solUsd ? lamportsUsd(holding.quote.quotedOut, solUsd) : null;
}

/**
 * S1's holding: the first by SPEC 8.5's rule (the totals' rows are already in its order) whose gap is a story, with an evidence
 * fact, that sells, or that was refused at any size and is the only one so refused (two or more are S2's). One that sells only in
 * parts is S5's, so S1's "no quote for it" is never said of it; a frozen or paused one was never asked. The story must also show
 * in the two figures the sentence prints: a gap that is all transfer fee is not one Jupiter's quote tells.
 */
function largestGap({ valuation, holdings, input }: Facts, oneRefused: boolean): { readonly row: GapRow; readonly saleUsd: Decimal | null } | undefined {
  for (const row of valuation.gap?.rows ?? []) {
    if (!(row.outcome === 'sells' || (row.outcome === 'no-quote' && oneRefused)) || !isStory(row.gapUsd, row.listedUsd)) continue;
    const holding = holdings.find((h) => h.mint === row.mint);
    if (!holding || evidenceFor({ holding, solUsd: input.solUsd, info: undefined, nowMs: input.nowMs }).line.length === 0) continue;
    const saleUsd = row.outcome === 'sells' ? quotedUsd(holding, input.solUsd) : null;
    if (saleUsd === null || isStory(sub(row.listedUsd, saleUsd), row.listedUsd)) return { row, saleUsd };
  }
  return undefined;
}

/** Holdings CoinGecko lists at a current price that Jupiter really refused, at any size or only at the whole amount. */
const refused = (holdings: readonly ClassifiedHolding[], scope: 'atAnySize' | 'atFullSize') =>
  holdings.flatMap((h) =>
    h.quote.kind === 'noQuote' && h.quote.scope === scope && h.listedValueUsd ? [{ mint: h.mint as string, listed: h.listedValueUsd, part: h.quote.part }] : [],
  );

/** What is listed less what Jupiter quoted of it, when it quoted a part; never below zero. The part is not printed. */
function gapBeyondPart({ listed, part }: ReturnType<typeof refused>[number], solUsd: Decimal | null): Decimal {
  const gap = part && solUsd ? sub(listed, lamportsUsd(part.sellable, solUsd)) : listed;
  return lt(gap, ZERO) ? ZERO : gap;
}

/**
 * The biggest story wins (SPEC 8.5, the builder's rule): S2, S5 and S1 each carry a gap, and the largest that is a story is the
 * headline; a tie goes S2, then S5, then S1. A refused holding's sale counts as zero, so S2's gap is its listed total.
 */
function headlineFields(facts: Facts): SlotFields | null {
  const { valuation, holdings, input } = facts;
  const unsellable = refused(holdings, 'atAnySize');
  const smaller = refused(holdings, 'atFullSize');
  const one = largestGap(facts, unsellable.length === 1);
  // In the order a tie is settled.
  const stories: { readonly gap: Decimal; readonly fields: SlotFields }[] = [];
  if (unsellable.length >= 2) {
    const totalUsd = sum(unsellable.map((u) => u.listed));
    if (isStory(totalUsd, totalUsd)) stories.push({ gap: totalUsd, fields: { slot: 'S2', count: unsellable.length, totalUsd } });
  }
  if (smaller.length > 0) {
    const listedUsd = sum(smaller.map((s) => s.listed));
    const gap = sum(smaller.map((s) => gapBeyondPart(s, input.solUsd)));
    const mint = smaller.length === 1 ? smaller[0]!.mint : null;
    if (isStory(gap, listedUsd)) stories.push({ gap, fields: { slot: 'S5', count: smaller.length, listedUsd, mint, symbol: mint ? cardSymbol(mint, holdings) : null } });
  }
  if (one) {
    const { row, saleUsd } = one;
    stories.push({ gap: row.gapUsd, fields: { slot: 'S1', mint: row.mint, symbol: cardSymbol(row.mint, holdings), listedUsd: row.listedUsd, reserveUsd: row.facts.poolMoneyUsd, saleUsd } });
  }
  const biggest = stories.reduce<(typeof stories)[number] | null>((top, s) => (!top || s.gap.gt(top.gap) ? s : top), null);
  if (biggest) return biggest.fields;
  // Neutral: only with something listed, and only when Jupiter answered for all of it but dust ("for them" must mean what was
  // asked): not after a failed quote, nor with a listed token it was never asked about (frozen, paused, empty pool).
  const { listed, gap } = valuation;
  const unanswered = holdings.some((h) => h.listedValueUsd && !(h.quote.kind === 'ok' || h.quote.kind === 'noQuote' || (h.quote.kind === 'skipped' && h.quote.reason === 'dust')));
  return listed.usd && listed.count > 0 && gap && !unanswered ? { slot: 'S4', listedUsd: listed.usd, saleUsd: gap.sellableOfListedUsd } : null;
}

function reclaimedFields(input: CardInput): Extract<SlotFields, { slot: 'S3' }> | null {
  const { receipt } = input;
  if (!receipt || receipt.owner !== input.owner || receipt.closedAccounts === 0) return null;
  return { slot: 'S3', accounts: receipt.closedAccounts, transactions: receipt.transactions.filter((t) => t.closed.length > 0).length, grossLamports: receipt.grossReturnedLamports };
}

function sentenceOf(fields: SlotFields, w: Required<Wording>): string | null {
  switch (fields.slot) {
    case 'S1': {
      const values = { symbol: fields.symbol, listed: usd(fields.listedUsd), ...(fields.reserveUsd ? { reserve: usd(fields.reserveUsd) } : {}), ...(fields.saleUsd ? { sale: usd(fields.saleUsd) } : {}) };
      // Without the pool's figures the middle sentence goes, whole.
      const parts = [fill(w.s1Listed, values), ...(fields.reserveUsd ? [fill(w.s1Pool, values)] : []), fill(fields.saleUsd ? w.s1Sale : w.s1NoQuote, values)];
      return parts.includes(null) ? null : parts.join(' ');
    }
    case 'S2':
      return fill(w.s2, { count: String(fields.count), total: usd(fields.totalUsd) });
    case 'S3': {
      let template = w.s3;
      // "1 account", "1 transaction": the plural word goes with a count of one.
      for (const [count, plural, one] of [[fields.accounts, '{accounts} accounts', '{accounts} account'], [fields.transactions, '{tx} transactions', '{tx} transaction']] as const) {
        if (count !== 1) continue;
        if (!template.includes(plural)) return null;
        template = template.replace(plural, one);
      }
      return fill(template, { accounts: String(fields.accounts), tx: String(fields.transactions), sol: solText(fields.grossLamports) });
    }
    case 'S4':
      return fill(w.s4, { listed: usd(fields.listedUsd), sale: usd(fields.saleUsd) });
    case 'S5':
      return fields.symbol ? fill(w.s5One, { symbol: fields.symbol, listed: usd(fields.listedUsd) }) : fill(w.s5Many, { count: String(fields.count), listed: usd(fields.listedUsd) });
  }
}

export function shareCard(input: CardInput): ShareCard {
  const none = (reason: Extract<ShareCard, { kind: 'none' }>['reason']): ShareCard => ({ kind: 'none', reason });
  const wording = input.wording ?? SHARE_CARD_WORDING;
  if (!complete(wording)) return none('wording-missing');
  if (!input.reading) return none('not-read');

  const fallback = input.coingeckoUnavailable;
  const valuation = aggregate(input);
  // The ranking could still change while a quote is out.
  if (valuation.notCounted.pending.count > 0) return none('still-quoting');
  if (!fallback && !input.solUsd) return none('no-sol-price');

  const { holdings } = classify(input.reading.accounts, input.readings, input.quotes);
  const mine = input.connected !== null && input.connected === input.owner;
  const voiced = (fields: SlotFields | null): Sentence | null | undefined => {
    if (!fields) return null;
    const text = sentenceOf(fields, wording);
    return text === null ? undefined : { fields, text: mine ? text : text.replace(/\bmy\b/g, "this wallet's") };
  };
  // Every headline slot speaks of CoinGecko's figures, so fallback mode has none (SPEC 11).
  const headline = voiced(fallback ? null : headlineFields({ valuation, holdings, input }));
  const reclaimed = voiced(reclaimedFields(input));
  if (headline === undefined || reclaimed === undefined) return none('wording-missing');
  if (!headline && !reclaimed) return none('nothing-to-say');

  const label = (template: string, fields: Readonly<Record<string, string>>) => fill(template, fields) ?? '';
  const figures = [
    ...(!fallback && valuation.listed.usd ? [label(SHARE_CARD_LABELS.listed, { usd: usd(valuation.listed.usd) })] : []),
    // Dollars here are Jupiter's SOL through a SOL price: in fallback mode only a price that is not CoinGecko's may make them.
    ...(valuation.couldSell.usd && (!fallback || input.solPriceSource === 'jupiter') ? [label(SHARE_CARD_LABELS.couldSell, { usd: usd(valuation.couldSell.usd) })] : []),
    ...(!fallback && valuation.cannotSell.usd ? [label(SHARE_CARD_LABELS.cannotSell, { usd: usd(valuation.cannotSell.usd) })] : []),
    ...(!reclaimed && valuation.rent.lamports > 0n ? [label(SHARE_CARD_LABELS.couldReclaim, { sol: solText(valuation.rent.lamports) })] : []),
  ];
  const quoted = [...input.quotes.values()].flatMap((q) => (q.kind === 'ok' || q.kind === 'noQuote' ? [q.quotedAt as number] : []));
  const date = new Date(quoted.length > 0 ? Math.min(...quoted) : input.nowMs).toISOString().slice(0, 10);
  const coingecko = fallback ? null : ATTRIBUTION.coingecko;
  const address = mine && input.showAddress ? shortAddress(input.owner) : null;
  return {
    kind: 'card',
    voice: mine ? 'mine' : 'this-wallet',
    headline,
    reclaimed,
    figures,
    date,
    tagline: TAGLINE,
    coingecko,
    jupiter: wording.jupiterLine,
    canonicalAddress: CANONICAL_ADDRESS,
    addressOffered: mine,
    address,
    lines: [...[headline, reclaimed].flatMap((s) => (s ? [s.text] : [])), ...figures, date, TAGLINE, ...(coingecko ? [coingecko.text] : []), wording.jupiterLine, CANONICAL_ADDRESS, ...(address ? [address] : [])],
  };
}
