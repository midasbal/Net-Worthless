// The wallet view, headless (APP_PLAN.md section 1): one address in, everything a screen shows out. It composes the engine and
// computes no figure of its own: reading (account-reader), prices and facts (enrichment), quotes (quote-scheduler), totals
// (aggregate), rows (classify, evidenceFor) and market records. Every published view is a copy; results for an address that has
// been replaced are dropped; a large wallet is recomputed at most a few times a second.
import { isAddress } from '@core/address';
import { aggregate, type Valuation } from '@core/aggregate';
import { classify, type ClassifiedHolding } from '@core/classify';
import type { QuoteResult } from '@core/domain';
import { evidenceFor, type Evidence } from '@core/evidence';
import { jupiterValues, shownReadings, solRate, type JupiterValues, type SolRate } from '@core/fallback';
import type { Clock, Fetch, Random, Sleep, UpstreamIo } from '@core/io';
import type { Listing } from '@core/listings';
import { holdingsOf, UNCHECKED, valueHolding, type MarketReading } from '@core/market';
import { analyseRecord, type MarketAnalysis } from '@core/market-analysis';
import type { DayCandle } from '@core/market-record';
import { fromBaseUnits, type Decimal } from '@core/money';
import { renderRecord, type RecordLine } from '@core/record-text';
import { lamportsUsd, planQuotes, SOL_MINT } from '@core/sellable';
import { infoTargets, type InfoReading } from '@core/token-info';
import type { WalletReading } from '@core/wallet-reading';

import { createRpcCall, ReadError, readWallet } from './account-reader';
import { createEnrichment } from './enrichment';
import { createJupiterOrderClient, type JupiterOrderClient } from './jupiter-order';
import { createJupiterPriceClient } from './jupiter-price';
import { createMarketRecords, type MarketRecord } from './market-record';
import { createQuoteScheduler } from './quote-scheduler';
import { withRetries } from './retries';

/** `ready`: every quote that will be asked has been answered. */
export type ViewPhase = 'idle' | 'reading' | 'pricing' | 'quoting' | 'ready' | 'failed';
export type ReadFailure = 'invalid-address' | 'rate-limited' | 'network' | 'unreadable';

export interface ViewRow {
  readonly holding: ClassifiedHolding;
  /** What the quote's SOL is worth; null with no quote or no SOL price. */
  readonly sellUsd: Decimal | null;
  /** For a holding that only sells in part: what that part would fetch. */
  readonly partUsd: Decimal | null;
  readonly evidence: Evidence;
  /** An approval on one of its accounts lets another address move it. */
  readonly delegated: boolean;
}

export type RecordView =
  | { readonly state: 'loading' }
  | {
      readonly state: 'done';
      readonly outcome: MarketRecord['state'];
      readonly analysis: MarketAnalysis;
      readonly lines: readonly RecordLine[];
      readonly series: readonly DayCandle[];
      readonly readAt: number;
    };

export interface WalletView {
  readonly phase: ViewPhase;
  readonly address: string | null;
  readonly failure: ReadFailure | null;
  /** Token accounts that have arrived, while the wallet is being read. */
  readonly accountsRead: number;
  readonly reading: WalletReading | null;
  readonly valuation: Valuation | null;
  /** Every holding, in the chain's order: the screen sorts. */
  readonly rows: readonly ViewRow[];
  readonly emptyAccounts: number;
  /** Holdings asked for a quote, and answered. */
  readonly quoted: { readonly done: number; readonly total: number };
  /** The SOL price behind every dollar figure of a sale, its source and when it was read. */
  readonly sol: (SolRate & { readonly at: number }) | null;
  /** When CoinGecko's token data was read. */
  readonly pricedAt: number | null;
  readonly refreshing: boolean;
  /** Jupiter's window is full: quoting is paused until it opens again. */
  readonly waiting: boolean;
  readonly coingecko: { readonly unavailable: boolean; readonly keyEnded: boolean };
  /** In fallback (SPEC 11): Jupiter's own prices. */
  readonly jupiterPrices: JupiterValues | null;
  readonly records: ReadonlyMap<string, RecordView>;
}

const NOTHING_QUOTED = { done: 0, total: 0 } as const;

export const IDLE_VIEW: WalletView = {
  phase: 'idle',
  address: null,
  failure: null,
  accountsRead: 0,
  reading: null,
  valuation: null,
  rows: [],
  emptyAccounts: 0,
  quoted: NOTHING_QUOTED,
  sol: null,
  pricedAt: null,
  refreshing: false,
  waiting: false,
  coingecko: { unavailable: false, keyEnded: false },
  jupiterPrices: null,
  records: new Map(),
};

export interface WalletViewDeps {
  readonly fetch: Fetch;
  readonly clock: Clock;
  readonly sleep: Sleep;
  readonly random: Random;
  /** A turn for the page between steps of decoding a large wallet (`yieldToBrowser`). */
  readonly pause?: () => Promise<void>;
  /** Jupiter's order call; the browser's own keyless client unless told otherwise. */
  readonly order?: JupiterOrderClient['order'];
  /** At most one recomputed view in this many milliseconds while data is arriving. */
  readonly publishEveryMs?: number;
}

/** A wait this long is Jupiter's window closing, not the ordinary space between two requests. */
const LONG_WAIT_MS = 3_000;
/** How long the first priced view waits for CoinGecko's first answer. */
const FIRST_ANSWER_MS = 1_500;

interface Run {
  readonly address: string;
  readonly abort: AbortController;
  phase: ViewPhase;
  failure: ReadFailure | null;
  accountsRead: number;
  reading: WalletReading | null;
  readings: ReadonlyMap<string, MarketReading>;
  quotes: ReadonlyMap<string, QuoteResult>;
  quoted: { done: number; total: number };
  sol: { usd: Decimal; fetchedAt: number } | null;
  pricedAt: number | null;
  jupiter: { values: JupiterValues; sol: Decimal | null; at: number } | null;
  listings: ReadonlyMap<string, Listing>;
  info: ReadonlyMap<string, InfoReading>;
  records: ReadonlyMap<string, RecordView>;
  refreshing: boolean;
}

const failureOf = (error: unknown): ReadFailure => {
  if (!(error instanceof ReadError)) return 'unreadable';
  if (error.code === 'invalid_address') return 'invalid-address';
  if (error.code === 'network') return 'network';
  return error.apiCode === 'rate_limited' ? 'rate-limited' : 'unreadable';
};

/** What the screen's figures are computed from, for what must show the same figures elsewhere: the share card. */
export interface ViewInputs {
  readonly owner: string;
  readonly reading: WalletReading;
  readonly readings: ReadonlyMap<string, MarketReading>;
  readonly quotes: ReadonlyMap<string, QuoteResult>;
  readonly solUsd: Decimal | null;
  readonly solPriceSource: 'coingecko' | 'jupiter';
  readonly coingeckoUnavailable: boolean;
  readonly pricedAt: number | null;
  readonly nowMs: number;
}

export function createWalletView(deps: WalletViewDeps) {
  const every = deps.publishEveryMs ?? 300;
  const listeners = new Set<() => void>();
  let view = IDLE_VIEW;
  let run: Run | null = null;
  let publishedAt = Number.NEGATIVE_INFINITY;
  let scheduled = false;
  let longWaits = 0;

  /** The sleep of the quote path: it says when Jupiter's window makes it wait. */
  const quoteSleep: Sleep = async (ms) => {
    if (ms < LONG_WAIT_MS) return deps.sleep(ms);
    longWaits += 1;
    publishSoon();
    try {
      await deps.sleep(ms);
    } finally {
      longWaits -= 1;
      publishSoon();
    }
  };
  const io: UpstreamIo = { fetch: (input, init) => deps.fetch(input, init), clock: deps.clock, sleep: quoteSleep, random: deps.random, log: () => {} };
  const rpc = withRetries(createRpcCall({ fetch: (input, init) => deps.fetch(input, init) }), deps);
  const enrichment = createEnrichment({ fetch: (input, init) => deps.fetch(input, init), clock: deps.clock, sleep: deps.sleep, random: deps.random });
  const records = createMarketRecords({ fetch: (input, init) => deps.fetch(input, init), clock: deps.clock, sleep: deps.sleep, random: deps.random, status: enrichment.status });
  const order = deps.order ?? createJupiterOrderClient({ io }).order;
  const jupiterPrices = createJupiterPriceClient({ io }).prices;
  const scheduler = createQuoteScheduler({ order, clock: deps.clock, sleep: quoteSleep });

  const current = (one: Run): boolean => run === one;

  function compose(one: Run): WalletView {
    const coingecko = enrichment.status.state();
    const nowMs = deps.clock.now();
    const rate = solRate(coingecko, { coingeckoSimple: one.sol?.usd ?? null, jupiter: one.jupiter?.sol ?? null });
    const rateAt = rate?.source === 'jupiter' ? one.jupiter?.at : one.sol?.fetchedAt;
    const base = {
      ...IDLE_VIEW,
      phase: one.phase,
      address: one.address,
      failure: one.failure,
      accountsRead: one.accountsRead,
      // Nothing of the wallet is handed out until reading is over: a screen shows its figures or its placeholders, never both.
      reading: one.phase === 'reading' ? null : one.reading,
      quoted: { ...one.quoted },
      sol: rate && rateAt !== undefined ? { ...rate, at: rateAt } : null,
      pricedAt: coingecko.unavailable ? null : one.pricedAt,
      refreshing: one.refreshing,
      waiting: longWaits > 0 && (one.phase === 'quoting' || one.refreshing),
      coingecko,
      jupiterPrices: coingecko.unavailable ? (one.jupiter?.values ?? null) : null,
      records: one.records,
    };
    if (base.reading === null || one.reading === null) return base;

    const readings = shownReadings(one.readings, coingecko);
    const solUsd = rate?.usd ?? null;
    const valuation = aggregate({ reading: one.reading, readings, quotes: one.quotes, solUsd, coingeckoUnavailable: coingecko.unavailable, nowMs });
    const classification = classify(one.reading.accounts, readings, one.quotes);
    const rows = classification.holdings.map((holding): ViewRow => {
      const evidence = evidenceFor({ holding, solUsd, info: one.info.get(holding.mint), listing: coingecko.unavailable ? undefined : one.listings.get(holding.mint), nowMs });
      const { quote } = holding;
      return {
        holding,
        sellUsd: quote.kind === 'ok' && solUsd ? lamportsUsd(quote.sellable, solUsd) : null,
        partUsd: quote.kind === 'noQuote' && quote.part && solUsd ? lamportsUsd(quote.part.sellable, solUsd) : null,
        evidence,
        delegated: evidence.risk.some((fact) => fact.id === 'account-delegate'),
      };
    });
    return { ...base, valuation, rows, emptyAccounts: classification.empty.length };
  }

  function publish(): void {
    view = run ? compose(run) : IDLE_VIEW;
    publishedAt = deps.clock.now();
    for (const listener of listeners) listener();
  }

  /** While data arrives: the first change shows at once, the rest are gathered. */
  function publishSoon(): void {
    if (scheduled) return;
    const wait = publishedAt + every - deps.clock.now();
    if (wait <= 0) return publish();
    scheduled = true;
    void deps.sleep(wait).then(() => {
      scheduled = false;
      publish();
    });
  }

  const plan = (one: Run) => {
    const readings = shownReadings(one.readings, enrichment.status.state());
    const valued = holdingsOf((one.reading as WalletReading).accounts).map((held) => valueHolding(held, readings.get(held.mint) ?? UNCHECKED));
    // In fallback Jupiter's own values order the queue, largest first.
    return planQuotes(valued, enrichment.status.state().unavailable && one.jupiter ? { orderBy: one.jupiter.values.values } : {});
  };

  async function price(one: Run): Promise<void> {
    const accounts = (one.reading as WalletReading).accounts;
    const mints = holdingsOf(accounts).map((h) => h.mint);
    const sol = enrichment.solPrice();
    // The SOL price's answer also says whether CoinGecko is there: waited for briefly, so that a screen does not draw itself
    // once without that knowledge and again with it.
    await Promise.race([sol, deps.sleep(FIRST_ANSWER_MS)]);
    if (!current(one)) return;
    one.phase = 'pricing';
    publish();
    one.sol = await sol;
    if (!current(one)) return;
    const read = await enrichment.read(mints, (found) => {
      if (!current(one)) return;
      one.readings = new Map(found);
      one.pricedAt = deps.clock.now();
      publishSoon();
    });
    if (!current(one)) return;
    one.readings = new Map(read.readings);
    one.pricedAt = deps.clock.now();

    if (enrichment.status.state().unavailable) {
      const prices = await jupiterPrices([...mints, SOL_MINT]);
      if (!current(one)) return;
      one.jupiter = { values: jupiterValues(accounts, prices), sol: prices.usd.get(SOL_MINT) ?? null, at: deps.clock.now() };
      return;
    }
    // What CoinGecko lists under these names, when the server has its index; it never holds anything up.
    const keep = (found: ReadonlyMap<string, Listing>) => {
      if (!current(one)) return;
      one.listings = new Map(found);
      publishSoon();
    };
    void enrichment.listings(one.readings, keep).then((answer) => {
      if (answer.ready) keep(answer.listings);
    });
  }

  async function quote(one: Run): Promise<void> {
    one.phase = 'quoting';
    const planned = plan(one);
    one.quoted = { done: 0, total: planned.jobs.length };
    publish();
    await scheduler.run(planned, {
      signal: one.abort.signal,
      onProgress: ({ done, total, results }) => {
        if (!current(one)) return;
        one.quotes = new Map(results);
        one.quoted = { done, total };
        publishSoon();
      },
    });
  }

  /** CoinGecko's risk facts for the few rows that most need them, once every quote has answered. */
  async function facts(one: Run): Promise<void> {
    const valuation = view.valuation;
    const targets = valuation && !enrichment.status.state().unavailable ? infoTargets(valuation) : [];
    if (targets.length === 0) return;
    const { readings } = await enrichment.info(targets);
    if (!current(one)) return;
    one.info = new Map(readings);
    publish();
  }

  async function open(address: string): Promise<void> {
    run?.abort.abort();
    const one: Run = {
      address,
      abort: new AbortController(),
      phase: 'reading',
      failure: null,
      accountsRead: 0,
      reading: null,
      readings: new Map(),
      quotes: new Map(),
      quoted: NOTHING_QUOTED,
      sol: null,
      pricedAt: null,
      jupiter: null,
      listings: new Map(),
      info: new Map(),
      records: new Map(),
      refreshing: false,
    };
    run = one;
    const fail = (failure: ReadFailure) => {
      one.phase = 'failed';
      one.failure = failure;
      publish();
    };
    if (!isAddress(address)) return fail('invalid-address');
    publish();
    try {
      const reading = await readWallet(address, {
        rpc,
        clock: deps.clock,
        ...(deps.pause ? { pause: deps.pause } : {}),
        onPage: (accounts) => {
          if (!current(one)) return;
          one.accountsRead = accounts;
          publishSoon();
        },
      });
      if (!current(one)) return;
      one.reading = reading;
    } catch (error) {
      if (current(one)) fail(failureOf(error));
      return;
    }
    try {
      await price(one);
      if (!current(one)) return;
      await quote(one);
      if (!current(one)) return;
      one.phase = 'ready';
      publish();
      await facts(one);
    } catch {
      // Nothing here is expected to throw. Should it, the screen says so and offers to read again; it never stays mid-phase.
      if (current(one)) fail('unreadable');
    }
  }

  /** Asks Jupiter for every quote again. An answer replaces the earlier one; an error leaves the earlier one with its time. */
  async function refreshQuotes(): Promise<void> {
    const one = run;
    if (!one || one.phase !== 'ready' || one.refreshing) return;
    one.refreshing = true;
    const planned = plan(one);
    one.quoted = { done: 0, total: planned.jobs.length };
    publish();
    try {
      one.sol = await enrichment.solPrice();
      if (current(one)) await askAgain(one, planned);
    } finally {
      one.refreshing = false;
      if (current(one)) publish();
    }
  }

  async function askAgain(one: Run, planned: ReturnType<typeof plan>): Promise<void> {
    await scheduler.run(planned, {
      fresh: true,
      signal: one.abort.signal,
      onProgress: ({ done, total, results }) => {
        if (!current(one)) return;
        const merged = new Map(one.quotes);
        for (const [mint, result] of results) if (result.kind === 'ok' || result.kind === 'noQuote') merged.set(mint, result);
        one.quotes = merged;
        one.quoted = { done, total };
        publishSoon();
      },
    });
  }

  /** The market record of one holding (SPEC 4.3), read when a reader opens it; a failed read can be opened again. */
  async function openRecord(mint: string): Promise<void> {
    const one = run;
    const row = view.rows.find((r) => r.holding.mint === mint);
    if (!one || !row) return;
    const known = one.records.get(mint);
    if (known && (known.state === 'loading' || (known.outcome !== 'unavailable' && known.outcome !== 'unreadable'))) return;
    const put = (record: RecordView) => {
      one.records = new Map(one.records).set(mint, record);
      publish();
    };
    put({ state: 'loading' });
    const { holding } = row;
    const listed = holding.listedValueUsd;
    const shown = listed ? { usd: listed, basis: 'current' as const } : holding.oldValueUsd ? { usd: holding.oldValueUsd, basis: 'old' as const } : null;
    const record = await records.record(mint, 'full', { shownUsd: shown?.usd ?? null });
    if (!current(one)) return;
    const nowMs = deps.clock.now();
    const stamp = holding.reading.marketData === 'read' ? (holding.reading.price?.lastTradeAt ?? null) : null;
    // A price is for the raw unit, so the balance is raw over the mint's decimals, whatever a wallet displays.
    const balance = holding.decimals === null ? null : fromBaseUnits(holding.raw, holding.decimals);
    const { quote: answer } = holding;
    const refusal = answer.kind === 'noQuote' ? { kind: answer.scope === 'atAnySize' ? ('no-quote' as const) : ('not-at-once' as const), at: answer.quotedAt } : null;
    const analysis = analyseRecord(record, { stamp, balance, shown, refused: refusal !== null, nowMs });
    const lines = renderRecord({ record, analysis, balance, stamp, refusal, asOfMs: nowMs });
    put({ state: 'done', outcome: record.state, analysis, lines, series: records.series(mint), readAt: nowMs });
  }

  return {
    view: (): WalletView => view,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** Null until the wallet has been read. */
    inputs(): ViewInputs | null {
      const one = run;
      if (!one || !one.reading || one.phase === 'reading') return null;
      const coingecko = enrichment.status.state();
      const rate = solRate(coingecko, { coingeckoSimple: one.sol?.usd ?? null, jupiter: one.jupiter?.sol ?? null });
      return {
        owner: one.address,
        reading: one.reading,
        readings: shownReadings(one.readings, coingecko),
        quotes: one.quotes,
        solUsd: rate?.usd ?? null,
        solPriceSource: rate?.source ?? 'coingecko',
        coingeckoUnavailable: coingecko.unavailable,
        pricedAt: coingecko.unavailable ? null : one.pricedAt,
        nowMs: deps.clock.now(),
      };
    },
    open,
    refreshQuotes,
    openRecord,
    /** Back to nothing: what was being asked for the last address is dropped. */
    close(): void {
      run?.abort.abort();
      run = null;
      publish();
    },
  };
}
export type WalletViewController = ReturnType<typeof createWalletView>;
