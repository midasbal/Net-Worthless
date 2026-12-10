// R2.1, browser side: CoinGecko's data for a wallet's mints through our own routes (planning/R21_DESIGN.md). Batches of 50, four
// at a time, asked with inactive sources so that every price says when its pool last traded; the ones older than CoinGecko's
// window are then asked for again by default, because that is the price CoinGecko lists. Kept in memory for a short while; a
// failed refresh leaves the earlier reading with its earlier time. A batch with no answer is "unchecked", never "unlisted".
import * as z from 'zod/mini';

import { isMint } from '@core/address';
import { API, COIN_INDEX, MINT_LIST_MAX, PRICING, REFERENCE_PRICE_IDS } from '@core/constants';
import { createCoinGeckoStatus, type CoinGeckoStatus } from '@core/fallback';
import type { Clock, Fetch, Random, Sleep } from '@core/io';
import { priceStatus, referenceReading, UNCHECKED, type MarketReading, type PoolMoney, type TokenFacts } from '@core/market';
import { isCoinId } from '@core/links';
import type { Listing } from '@core/listings';
import { lt, parseDecimal, tryParseDecimal, ZERO, type Decimal } from '@core/money';
import type { InfoReading, RiskFacts } from '@core/token-info';
import { safeImageUrl, sanitizeTokenName, sanitizeTokenSymbol, type UntrustedText } from '@core/untrusted-text';

import { createLookup, createRpcCall, ReadError, type RpcCall } from './account-reader';
import { withRetries } from './simulation-gate';

const decimal = z.nullable(z.string());
const pool = z.object({ address: z.string(), name: z.string(), createdAt: z.nullable(z.string()), reserveUsd: decimal, volume24hUsd: decimal, otherSide: z.optional(z.enum(['money', 'token', 'unknown'])), money: z.optional(z.nullable(z.object({ asset: z.enum(['SOL', 'USDC', 'USDT']), usd: z.string() }))) });
const row = z.object({ mint: z.string(), name: z.string(), symbol: z.string(), decimals: z.number(), imageUrl: z.nullable(z.string()), priceUsd: decimal, totalReserveUsd: decimal, volume24hUsd: decimal, topPools: z.array(pool), lastTradeAt: z.nullable(z.number()) });
const answer = z.object({ read: z.array(z.unknown()), unreadable: z.array(z.string()), unlisted: z.array(z.string()) });
const solAnswer = z.object({ result: z.object({ value: z.string(), reference: z.optional(z.record(z.string(), z.string())) }) });
const listedCoin = z.object({ name: z.string(), id: z.nullable(z.string()) });
const listingsAnswer = z.object({ ready: z.boolean(), results: z.array(z.object({ mint: z.string(), listed: z.optional(listedCoin), other: z.optional(z.object({ name: z.string(), symbol: z.string(), id: z.nullable(z.string()), mint: z.string() })) })) });
const failure = z.object({ error: z.object({ code: z.string(), reason: z.optional(z.string()) }) });
const authority = z.enum(['yes', 'no', 'unknown']);
const infoAnswer = z.object({ mint: z.string(), gtScore: z.nullable(z.number()), holderCount: z.nullable(z.number()), holdersAsOf: z.nullable(z.string()), top10SharePercent: z.nullable(z.string()), mintAuthority: authority, freezeAuthority: authority });

type Row = z.infer<typeof row>;

const optional = (text: string | null): Decimal | null => (text === null ? null : (tryParseDecimal(text) ?? null));

const HUNDRED = parseDecimal('100');
/** A figure that cannot be right is not shown. */
function riskFacts(a: z.infer<typeof infoAnswer>): RiskFacts {
  const share = optional(a.top10SharePercent);
  const asOf = a.holdersAsOf === null ? Number.NaN : Date.parse(a.holdersAsOf);
  return {
    holdersAsOf: Number.isNaN(asOf) ? null : asOf,
    gtScore: a.gtScore !== null && a.gtScore >= 0 && a.gtScore <= 100 ? a.gtScore : null,
    holderCount: a.holderCount !== null && Number.isSafeInteger(a.holderCount) && a.holderCount >= 0 ? a.holderCount : null,
    top10SharePercent: share && !lt(share, ZERO) && !lt(HUNDRED, share) ? share : null,
    mintAuthority: a.mintAuthority,
    freezeAuthority: a.freezeAuthority,
  };
}

const moneyOf = (m: { asset: PoolMoney['asset']; usd: string } | null | undefined): PoolMoney | null => {
  const usd = m ? tryParseDecimal(m.usd) : undefined;
  return m && usd ? { asset: m.asset, usd } : null;
};

const factsOf = (r: Row): TokenFacts => ({
  name: sanitizeTokenName(r.name),
  symbol: sanitizeTokenSymbol(r.symbol),
  imageUrl: safeImageUrl(r.imageUrl),
  decimals: r.decimals,
  totalReserveUsd: optional(r.totalReserveUsd),
  volume24hUsd: optional(r.volume24hUsd),
  topPools: r.topPools.map((p) => ({ address: p.address, name: sanitizeTokenName(p.name), createdAt: p.createdAt, reserveUsd: optional(p.reserveUsd), volume24hUsd: optional(p.volume24hUsd), money: moneyOf(p.money), otherSide: p.otherSide ?? 'unknown' })),
});

export interface EnrichmentDeps {
  readonly fetch: Fetch;
  readonly origin?: string;
  readonly clock: Clock;
  readonly sleep: Sleep;
  readonly random: Random;
  /** Shared with the market records, so that one state says whether CoinGecko is there. */
  readonly status?: CoinGeckoStatus;
}

export interface Enrichment {
  readonly readings: ReadonlyMap<string, MarketReading>;
  /** The server says CoinGecko is unavailable (SPEC 11). */
  readonly unavailable: boolean;
}

export interface Listings {
  /** False while the server is still loading CoinGecko's list of coins: nothing is known yet, which is not "no match". */
  readonly ready: boolean;
  readonly listings: ReadonlyMap<string, Listing>;
}

export interface SolPrice {
  readonly usd: Decimal;
  readonly fetchedAt: number;
}

const chunks = <T>(list: readonly T[], size: number): T[][] => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

/** Runs the jobs, at most `limit` at once, in the order given. */
async function pooled<T>(jobs: readonly T[], limit: number, run: (job: T) => Promise<void>): Promise<void> {
  const queue = [...jobs];
  await Promise.all(
    Array.from({ length: Math.min(limit, queue.length) }, async () => {
      for (let job = queue.shift(); job !== undefined; job = queue.shift()) await run(job);
    }),
  );
}

export function createEnrichment(deps: EnrichmentDeps) {
  const status = deps.status ?? createCoinGeckoStatus();
  const origin = deps.origin === undefined ? {} : { origin: deps.origin };
  const post: RpcCall = withRetries(createRpcCall({ fetch: deps.fetch, ...origin, path: '/api/cg/tokens' }), deps);
  const cache = new Map<string, Exclude<MarketReading, { marketData: 'unchecked' }>>();
  let sol: SolPrice | null = null;
  /** CoinGecko's reference price of each asset that has one, as last read (SPEC 4.2): kept with the SOL price's time. */
  const references = new Map<string, Decimal>();
  const isReferenced = (mint: string): boolean => Object.hasOwn(REFERENCE_PRICE_IDS, mint);
  /** What a screen is given for a mint: SOL, wrapped SOL, USDC and USDT at their reference price, never at a pool's. */
  const shown = (mint: string, reading: MarketReading): MarketReading => (isReferenced(mint) && reading.marketData === 'read' ? referenceReading(reading, references.get(mint)) : reading);
  const listingsCall: RpcCall = withRetries(createRpcCall({ fetch: deps.fetch, ...origin, path: '/api/cg/listings' }), deps);
  const lookup: RpcCall = withRetries(createLookup({ fetch: deps.fetch, ...origin, path: '/api/cg/token-info' }), deps);
  const infoKept = new Map<string, Exclude<InfoReading, { state: 'unchecked' }>>();
  const infoAsked = new Map<string, Promise<InfoReading>>();

  /** One batch: the rows by mint, and which mints have a broken row or none. Null when there was no usable answer. */
  async function ask(mints: readonly string[], inactiveSource: boolean, state: { unavailable: boolean }) {
    if (state.unavailable) return null;
    try {
      const parsed = z.safeParse(answer, await post({ mints, inactiveSource }));
      if (!parsed.success) return null;
      status.answered();
      const rows = new Map<string, Row>();
      const unreadable = new Set(parsed.data.unreadable);
      for (const item of parsed.data.read) {
        const one = z.safeParse(row, item);
        if (one.success && (one.data.priceUsd === null || tryParseDecimal(one.data.priceUsd) !== undefined)) rows.set(one.data.mint, one.data);
        else {
          const mint = (item as { mint?: unknown } | null)?.mint;
          if (typeof mint === 'string') unreadable.add(mint);
        }
      }
      return { rows, unreadable, unlisted: new Set(parsed.data.unlisted) };
    } catch (error) {
      if (!(error instanceof ReadError)) throw error;
      status.failed(error.apiCode, error.reason);
      if (error.apiCode === 'coingecko_unavailable') state.unavailable = true;
      return null;
    }
  }

  async function read(mints: readonly string[], onProgress?: (readings: ReadonlyMap<string, MarketReading>) => void): Promise<Enrichment> {
    const wanted = [...new Set(mints)];
    const state = { unavailable: false };
    const readings = new Map<string, MarketReading>();
    const due: string[] = [];
    // Their reference prices first: the same request as the SOL price, kept for its time.
    if (wanted.some(isReferenced)) await solPrice();
    for (const mint of wanted) {
      const known = cache.get(mint);
      readings.set(mint, known ? shown(mint, known) : UNCHECKED);
      if (!known || deps.clock.now() - known.fetchedAt >= PRICING.tokenTtlMs) due.push(mint);
    }
    const keep = (mint: string, reading: Exclude<MarketReading, { marketData: 'unchecked' }>) => {
      cache.set(mint, reading);
      readings.set(mint, shown(mint, reading));
    };

    /** Prices from an inactive pool, to be asked for again by default. */
    const old: string[] = [];
    await pooled(chunks(due, MINT_LIST_MAX.tokensMulti), PRICING.concurrentBatches, async (batch) => {
      const result = await ask(batch, true, state);
      if (!result) return; // what was known stays, with its own time; otherwise unchecked
      const fetchedAt = deps.clock.now();
      for (const mint of batch) {
        const found = result.rows.get(mint);
        if (found) {
          const usd = optional(found.priceUsd);
          const status = priceStatus(found.lastTradeAt, fetchedAt);
          if (usd && status === 'old') old.push(mint);
          keep(mint, { marketData: 'read', token: factsOf(found), price: usd ? { usd, status, lastTradeAt: found.lastTradeAt } : null, fetchedAt });
        } else if (result.unreadable.has(mint)) keep(mint, { marketData: 'unreadable', fetchedAt });
        else if (result.unlisted.has(mint)) keep(mint, { marketData: 'unlisted', fetchedAt });
      }
      onProgress?.(readings);
    });

    await pooled(chunks(old, MINT_LIST_MAX.tokensMulti), PRICING.concurrentBatches, async (batch) => {
      const result = await ask(batch, false, state);
      if (!result) return; // stays "old": not shown to be listed
      for (const mint of batch) {
        const usd = optional(result.rows.get(mint)?.priceUsd ?? null);
        const known = cache.get(mint);
        // CoinGecko's default answer has a price after all: that is what it lists, from a pool it holds to be active.
        if (usd && known?.marketData === 'read') keep(mint, { ...known, price: { usd, status: 'current', lastTradeAt: null } });
      }
      onProgress?.(readings);
    });
    return { readings, unavailable: state.unavailable };
  }

  /** One token's information. "None" is an answer and is kept like one; a failure is not kept. */
  async function askInfo(mint: string, state: { unavailable: boolean }): Promise<InfoReading> {
    if (state.unavailable) return { state: 'unchecked' };
    try {
      const parsed = z.safeParse(infoAnswer, await lookup({ mint }));
      if (!parsed.success || parsed.data.mint !== mint) return { state: 'unchecked' };
      const reading = { state: 'read' as const, facts: riskFacts(parsed.data), fetchedAt: deps.clock.now() };
      infoKept.set(mint, reading);
      return reading;
    } catch (error) {
      if (!(error instanceof ReadError)) throw error;
      status.failed(error.apiCode, error.reason);
      if (error.apiCode === 'coingecko_unavailable') state.unavailable = true;
      if (error.apiCode !== 'not_found') return { state: 'unchecked' };
      const reading = { state: 'none' as const, fetchedAt: deps.clock.now() };
      infoKept.set(mint, reading);
      return reading;
    }
  }

  /** Token information (R2.5), each mint asked once: kept for the route's own cache time, and shared while in flight. */
  async function info(mints: readonly string[], onProgress?: (readings: ReadonlyMap<string, InfoReading>) => void): Promise<{ readonly readings: ReadonlyMap<string, InfoReading>; readonly unavailable: boolean }> {
    const state = { unavailable: status.state().unavailable };
    const readings = new Map<string, InfoReading>();
    // In fallback nothing kept from before is handed out (SPEC 11).
    if (state.unavailable) return { readings: new Map([...new Set(mints)].map((mint) => [mint, { state: 'unchecked' }])), unavailable: true };
    await pooled([...new Set(mints)], PRICING.concurrentBatches, async (mint) => {
      const kept = infoKept.get(mint);
      if (kept && deps.clock.now() - kept.fetchedAt < API.cacheSeconds.tokenInfo * 1000) readings.set(mint, kept);
      else {
        let asked = infoAsked.get(mint);
        if (!asked) {
          asked = askInfo(mint, state).finally(() => infoAsked.delete(mint));
          infoAsked.set(mint, asked);
        }
        readings.set(mint, await asked);
      }
      onProgress?.(readings);
    });
    return { readings, unavailable: state.unavailable };
  }

  /** SOL in USD. A failed refresh returns the earlier one with its time; null if there never was one, and in fallback. */
  async function solPrice(): Promise<SolPrice | null> {
    const shown = () => (status.state().unavailable ? null : sol);
    if (sol && deps.clock.now() - sol.fetchedAt < PRICING.solTtlMs) return shown();
    try {
      const response = await deps.fetch(`${deps.origin ?? ''}/api/cg/sol-price`, { method: 'GET' });
      const body: unknown = await response.json();
      const failed = z.safeParse(failure, body);
      if (failed.success) status.failed(failed.data.error.code, failed.data.error.reason);
      const parsed = z.safeParse(solAnswer, body);
      const usd = parsed.success ? tryParseDecimal(parsed.data.result.value) : undefined;
      if (response.ok && usd) {
        sol = { usd, fetchedAt: deps.clock.now() };
        for (const [mint, text] of Object.entries(parsed.success ? (parsed.data.result.reference ?? {}) : {})) {
          const price = isReferenced(mint) ? tryParseDecimal(text) : undefined;
          if (price && price.gt(ZERO)) references.set(mint, price);
        }
      }
    } catch {
      // no network: the earlier price, if any, with its time
    }
    return shown();
  }

  /** One round of asking: what the server's index says of these holdings, 50 at a time. Not ready if any answer says so; stops quietly on an error. */
  async function askListings(tokens: readonly { readonly mint: string; readonly symbol: string; readonly name: string }[]): Promise<Listings> {
    const found = new Map<string, Listing>();
    let ready = true;
    for (const batch of chunks(tokens, MINT_LIST_MAX.tokensMulti)) {
      try {
        const parsed = z.safeParse(listingsAnswer, await listingsCall({ tokens: batch }));
        if (!parsed.success) return { ready: false, listings: found };
        ready &&= parsed.data.ready;
        const asked = new Set(batch.map((t) => t.mint));
        for (const r of parsed.data.results) {
          if (!asked.has(r.mint)) continue;
          if (r.listed) found.set(r.mint, { kind: 'listed', name: sanitizeTokenName(r.listed.name), id: isCoinId(r.listed.id) ? r.listed.id : null });
          else if (r.other && isMint(r.other.mint)) found.set(r.mint, { kind: 'other', name: sanitizeTokenName(r.other.name), symbol: sanitizeTokenSymbol(r.other.symbol), id: isCoinId(r.other.id) ? r.other.id : null, mint: r.other.mint });
        }
      } catch (error) {
        if (!(error instanceof ReadError)) throw error;
        status.failed(error.apiCode, error.reason);
        return { ready: false, listings: found };
      }
    }
    return { ready, listings: found };
  }

  /**
   * What CoinGecko lists among these holdings (the readings of `read`, which carry each name and symbol). It never delays reading a
   * wallet: it answers at once, and while the server's index is still loading `ready` is false. With `onReady` it asks again every
   * few seconds, a few times, and calls it with the results when the index is there; without it, ask again later. In fallback,
   * nothing is asked and nothing is shown.
   */
  async function listings(readings: ReadonlyMap<string, MarketReading>, onReady?: (found: ReadonlyMap<string, Listing>) => void): Promise<Listings> {
    if (status.state().unavailable) return { ready: false, listings: new Map() };
    const tokens = [...readings].map(([mint, r]) => ({ mint, symbol: r.marketData === 'read' ? r.token.symbol : '', name: r.marketData === 'read' ? r.token.name : '' }));
    const first = await askListings(tokens);
    if (!first.ready && onReady) {
      void (async () => {
        for (let round = 0; round < COIN_INDEX.polls; round += 1) {
          await deps.sleep(COIN_INDEX.pollMs);
          if (status.state().unavailable) return;
          const next = await askListings(tokens);
          if (next.ready) return onReady(next.listings);
        }
      })();
    }
    return first;
  }

  /** CoinGecko's symbols for these mints, as already sanitised by `read`: what the receipt names tokens by (R5.1). */
  async function symbols(mints: readonly string[]): Promise<ReadonlyMap<string, UntrustedText>> {
    const { readings } = await read(mints);
    // In fallback no CoinGecko data is shown, a name kept from before included.
    if (status.state().unavailable) return new Map();
    return new Map([...readings].flatMap(([mint, r]) => (r.marketData === 'read' && r.token.symbol !== '' ? [[mint, r.token.symbol] as const] : [])));
  }

  return { read, solPrice, info, symbols, listings, status };
}
