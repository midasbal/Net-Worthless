// R5.3: fallback mode. The recorded authentication-failure 401 goes through the real routes and breaker, the browser clients read
// what those routes answer, and a close runs on the chain model. Offline: recordings and test inputs only.
import { describe, expect, it } from 'vitest';

import { readWallet } from '@client/account-reader';
import { createCloseController } from '@client/action-controller';
import { createEnrichment } from '@client/enrichment';
import { createJupiterPriceClient } from '@client/jupiter-price';
import { createMarketRecords } from '@client/market-record';
import { aggregate } from '@core/aggregate';
import type { Mint } from '@core/address';
import { ATTRIBUTION, HACKATHON_KEY_ENDS_AT_MS, PRICING, UPSTREAM } from '@core/constants';
import { FALLBACK_TEXT } from '@core/copy/fallback';
import { createCoinGeckoStatus, fallbackView, jupiterValues, shownReadings, solRate } from '@core/fallback';
import type { Fetch } from '@core/io';
import { holdingsOf, UNCHECKED, valueHolding } from '@core/market';
import { parseDecimal } from '@core/money';
import { planQuotes, SOL_MINT } from '@core/sellable';
import { shareCard } from '@core/share-card';

import { jsonOf, makeApi, request, type Upstreams } from './support/api';
import { RENT } from './support/chain-model';
import { OWNER, world } from './support/execution-world';
import { loadFixture } from './support/fixtures';
import { addressFrom } from './support/token-bytes';
import { fixtureStep, testIo } from './support/upstream';

const priceFixture = loadFixture('jupiter', 'price-v3-compare');
const recordedPrices = priceFixture.response.body as Record<string, { usdPrice: number }>;
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v' as Mint;
const EPCT = 'CvB1ztJvpYQPvdPBePtRzjL4aQidjydtUz61NWgcgQtP' as Mint;
const invalidKey: NonNullable<Upstreams['coingecko']> = () => fixtureStep('coingecko', 'error-401-invalid-key-fake');
const mints = (n: number) => Array.from({ length: n }, (_, i) => addressFrom(2_000 + i) as string);

/** The browser's fetch, answered by the server's own route handlers. */
function browser(routes: ReturnType<typeof makeApi>['routes']): Fetch {
  const handlers: Record<string, (r: Request) => Promise<Response>> = { '/api/cg/tokens': routes.tokens, '/api/cg/token-info': routes.tokenInfo, '/api/cg/token-pools': routes.tokenPools, '/api/cg/sol-price': routes.solPrice };
  return async (url, init) => {
    const { pathname, search } = new URL(String(url), 'https://app.test');
    return handlers[pathname]!(request((init?.method ?? 'GET') as 'GET' | 'POST', `${pathname}${search}`, init?.body ? (JSON.parse(String(init.body)) as unknown) : undefined));
  };
}

function app(coingecko: NonNullable<Upstreams['coingecko']>, options: { forceUnavailable?: boolean } = {}) {
  const server = makeApi({ coingecko }, options);
  const status = createCoinGeckoStatus();
  const deps = { fetch: browser(server.routes), clock: server.t.io.clock, sleep: server.t.io.sleep, random: () => 0.5, status };
  return { server, status, enrichment: createEnrichment(deps), records: createMarketRecords(deps) };
}

const priceClient = (steps: Parameters<typeof testIo>[0]) => {
  const t = testIo(steps);
  return { t, client: createJupiterPriceClient({ io: t.io }) };
};

describe('the recorded authentication failure takes the app into fallback', () => {
  const trip = async (a: ReturnType<typeof app>) => {
    await a.enrichment.read([USDC]);
    await a.enrichment.solPrice();
    return a.enrichment.read([USDC]);
  };

  it('trips through the probe; the screen says so, shows no CoinGecko data or attribution, and empty accounts still close', async () => {
    const a = app(invalidKey);
    const read = await trip(a);
    expect(read.unavailable).toBe(true);
    expect(a.server.upstreamCalls.filter((c) => c.url.endsWith(`/tokens/multi/${SOL_MINT}`))).toHaveLength(1);
    const view = fallbackView(a.status.state());
    expect(view).toMatchObject({ banner: FALLBACK_TEXT.banner(false), burnOff: FALLBACK_TEXT.burnOff, attribution: { coingecko: null, jupiter: ATTRIBUTION.jupiter } });
    expect(view.banner).toBe('CoinGecko insights are paused. Prices below come from Jupiter. Closing empty accounts and selling still work; burning is off.');

    const w = await world({ 0: {}, 1: {}, 2: { amount: 5_000_000n, mint: USDC }, 3: { amount: 7_000_000n, mint: EPCT } });
    const controller = createCloseController({ ...w.deps, executor: w.executor() });
    const offer = await controller.prepare({ address: OWNER, ownerKind: 'wallet' });
    if (offer.kind !== 'offer') throw new Error(offer.explanation);
    const closed = await controller.confirm(offer.review);
    expect(closed).toMatchObject({ kind: 'done', receipt: { closedAccounts: 2, grossReturnedLamports: 2n * RENT } });

    // Paper values are Jupiter's, in their own words; what Jupiter does not price says so and is not zero.
    const { client } = priceClient([{ status: 200, body: recordedPrices }]);
    const prices = await client.prices([SOL_MINT, USDC, EPCT]);
    const wallet = await readWallet(OWNER, { rpc: w.deps.rpc, clock: w.deps.clock });
    const values = jupiterValues(wallet.accounts, prices);
    expect(values.rows.get(USDC)?.text).toBe("Jupiter's price: $5.00");
    expect(values.rows.get(EPCT)).toEqual({ usd: null, text: FALLBACK_TEXT.noPrice });
    expect(values.total?.text).toBe("At Jupiter's prices: $5.00, for 1 of 2 tokens.");

    const readings = shownReadings(new Map(), a.status.state());
    const input = { reading: wallet, readings, quotes: new Map(), solUsd: prices.usd.get(SOL_MINT)!, coingeckoUnavailable: true, nowMs: w.deps.clock.now() };
    expect(aggregate(input).listed).toMatchObject({ usd: null, why: 'CoinGecko is unavailable.' });
    expect(JSON.stringify(values.total)).not.toMatch(/coingecko/i);
    // The card: only what was closed, and no CoinGecko line.
    const quotes = new Map([USDC, EPCT].map((m) => [m as string, { kind: 'error' as const, transient: true, code: 'timeout' as const }]));
    const card = shareCard({ ...input, quotes, owner: OWNER, connected: OWNER, receipt: closed.receipt, showAddress: false, solPriceSource: 'jupiter' });
    expect(card.kind === 'card' && [card.headline, card.coingecko, card.lines.join(' ').match(/coingecko/i)]).toEqual([null, null, null]);
    expect(await a.enrichment.symbols([USDC])).toEqual(new Map());
  });

  it('hands out nothing CoinGecko said before the outage: no SOL price, token facts or record', async () => {
    const down = { now: false };
    const a = app((_b, call) =>
      down.now ? fixtureStep('coingecko', 'error-401-invalid-key-fake') : fixtureStep('coingecko', call.url.includes('/simple/price') ? 'simple-price-sol' : call.url.includes('/info') ? 'token-info-gofx' : 'token-pools-unknown-404'),
    );
    const GOFX = 'GFX1ZjR2P15tmrSwow6FjyDYcEkoFb4p4gJCpLBjaxHD';
    expect(await a.enrichment.solPrice()).not.toBeNull();
    expect((await a.enrichment.info([GOFX])).readings.get(GOFX)?.state).toBe('read');
    expect((await a.records.record(GOFX, 'recent')).state).toBe('no-pool');
    a.status.failed('coingecko_unavailable');
    down.now = true;
    expect(await a.enrichment.solPrice()).toBeNull();
    expect((await a.enrichment.info([GOFX])).readings.get(GOFX)).toEqual({ state: 'unchecked' });
    expect(await a.records.record(GOFX, 'recent')).toMatchObject({ state: 'unavailable', calls: 0 });
  });

  it('says the key ended once it has', async () => {
    const a = app(invalidKey);
    a.server.t.advance(HACKATHON_KEY_ENDS_AT_MS + 1 - a.server.t.io.clock.now());
    await trip(a);
    expect(fallbackView(a.status.state()).banner).toContain('(the hackathon key ended 31 Dec)');
  });

  it('a pool read that is refused counts too, and a later answered batch ends the state', async () => {
    const a = app(invalidKey, { forceUnavailable: true });
    await a.records.record(USDC, 'recent');
    expect(a.status.state().unavailable).toBe(true);
    a.status.answered();
    expect(fallbackView(a.status.state())).toMatchObject({ banner: null, burnOff: null, attribution: { coingecko: ATTRIBUTION.coingecko } });
  });
});

describe('what never trips it', () => {
  it('the recorded plan-restriction and validation 401s: no fallback, however often', async () => {
    for (const name of ['error-401-plan-restriction-10005', 'error-401-validation-holders-cap']) {
      const a = app(() => fixtureStep('coingecko', name));
      for (let i = 0; i < 6; i += 1) await a.enrichment.read([USDC]);
      expect([a.status.state().unavailable, a.server.upstreamCalls.some((c) => c.url.includes(SOL_MINT))], name).toEqual([false, false]);
    }
  });

  it('a request that fails validation: nothing is sent, nothing counts', async () => {
    const { routes, upstreamCalls } = makeApi({ coingecko: invalidKey });
    for (let i = 0; i < 5; i += 1) {
      for (const response of [await routes.tokens(request('POST', '/api/cg/tokens', { mints: ['nope'] })), await routes.tokenInfo(request('GET', '/api/cg/token-info?mint=nope'))]) expect(response.status).toBe(400);
    }
    expect(upstreamCalls).toHaveLength(0);
    expect((await jsonOf(await routes.solPrice(request('GET', '/api/cg/sol-price')))).error?.code).toBe('upstream_rejected');
  });
});

describe('the manual override is the deployment’s, never a request’s', () => {
  const attempts = [
    request('GET', '/api/cg/sol-price?COINGECKO_FORCE_UNAVAILABLE=1'),
    request('GET', '/api/cg/sol-price', undefined, { headers: { 'x-coingecko-force-unavailable': 'true', cookie: 'COINGECKO_FORCE_UNAVAILABLE=true' } }),
  ];
  const sol = () => fixtureStep('coingecko', 'simple-price-sol');

  it('a request cannot switch it on', async () => {
    const { routes } = makeApi({ coingecko: sol });
    const [query, header] = [await routes.solPrice(attempts[0]!), await routes.solPrice(attempts[1]!)];
    expect([query.status, header.status]).toEqual([400, 200]);
    const body = await routes.tokens(request('POST', '/api/cg/tokens', { mints: [USDC], forceUnavailable: true }));
    expect(body.status).toBe(400);
    expect((await routes.solPrice(request('GET', '/api/cg/sol-price'))).status).toBe(200);
  });

  it('nor off, and /api/health says CoinGecko is degraded', async () => {
    const { routes, upstreamCalls } = makeApi({ coingecko: sol }, { forceUnavailable: true });
    const header = await routes.solPrice(request('GET', '/api/cg/sol-price', undefined, { headers: { 'x-coingecko-force-unavailable': 'false' } }));
    expect(header.status).toBe(503);
    expect((await jsonOf(await routes.health(request('GET', '/api/health')))).result).toMatchObject({ coingecko: 'degraded' });
    expect(upstreamCalls).toHaveLength(0);
  });
});

describe('the SOL price behind sale values (SPEC 5, FB-37)', () => {
  const [simple, onchain, jupiter] = [parseDecimal('60.87'), parseDecimal('59.024000944'), parseDecimal('60.78')];
  const ok = { unavailable: false, keyEnded: false };
  const down = { unavailable: true, keyEnded: false };
  /** A wallet holding one wrapped SOL that the onchain row prices at $59.02. */
  const wrapped = (solUsd: ReturnType<typeof parseDecimal> | null) => ({
    reading: { accounts: [{ address: addressFrom(1), mint: SOL_MINT, amount: 1_000_000_000n, decimals: 9, display: null, frozen: false, isNative: true, lamports: 1_002_039_280n, mintExtensions: [], accountExtensions: [], flags: [], condition: { kind: 'holding' } } as never], pages: [] },
    readings: new Map([[SOL_MINT, { marketData: 'read' as const, fetchedAt: 0, token: { name: 'W' as never, symbol: 'SOL' as never, imageUrl: null, decimals: 9, totalReserveUsd: null, volume24hUsd: null, topPools: [] }, price: { usd: onchain, status: 'current' as const, lastTradeAt: 0 } }]]),
    quotes: new Map([[SOL_MINT, { kind: 'ok' as const, sellable: 1_000_000_000n as never, quotedOut: 1_000_000_000n as never, priceImpact: null, quotedAt: 0 as never, approximate: false }]]),
    solUsd, coingeckoUnavailable: false, nowMs: 0,
  });

  it('is CoinGecko\u2019s /simple/price, and Jupiter\u2019s only in fallback', () => {
    expect(solRate(ok, { coingeckoSimple: simple, jupiter })).toEqual({ usd: simple, source: 'coingecko' });
    expect(solRate(down, { coingeckoSimple: simple, jupiter })).toEqual({ usd: jupiter, source: 'jupiter' });
    expect(aggregate(wrapped(solRate(ok, { coingeckoSimple: simple, jupiter })!.usd)).couldSell.usd?.toFixed()).toBe('60.87');
  });

  it('with none from the chosen source there are no dollars: neither the other source nor the onchain row stands in', () => {
    expect(solRate(ok, { coingeckoSimple: null, jupiter })).toBeNull();
    expect(solRate(down, { coingeckoSimple: simple, jupiter: null })).toBeNull();
    const none = aggregate(wrapped(null));
    expect([none.couldSell.usd, none.couldSell.why, none.gap]).toEqual([null, 'The SOL price could not be read.', null]);
  });

  it('a refresh that fails keeps the earlier /simple/price with its own time; one never read is none', async () => {
    const down = { now: false };
    const a = app(() => (down.now ? { status: 503, body: {} } : fixtureStep('coingecko', 'simple-price-sol')));
    const first = (await a.enrichment.solPrice())!;
    down.now = true;
    a.server.t.advance(PRICING.solTtlMs);
    expect(await a.enrichment.solPrice()).toEqual(first);
    expect(await app(() => ({ status: 503, body: {} })).enrichment.solPrice()).toBeNull();
    // No other route was asked for a price to put in its place.
    expect(a.server.upstreamCalls.every((c) => c.url.includes('/simple/price'))).toBe(true);
  });
});

describe('Jupiter’s prices', () => {
  it('reads the recorded answer: exact figures, and the tokens it leaves out stay without a price', async () => {
    const asked = (priceFixture.provenance.query['ids'] as string).split(',');
    const { t, client } = priceClient([{ status: 200, body: recordedPrices }]);
    const prices = await client.prices(asked);
    expect(t.calls.map((c) => c.url)).toEqual([`${UPSTREAM.jupiter.origin}/price/v3?ids=${asked.join(',')}`]);
    expect([asked.length, prices.usd.size, prices.unanswered.size, prices.usd.has(EPCT)]).toEqual([15, 13, 0, false]);
    expect(prices.usd.get(USDC)?.toFixed()).toBe(String(recordedPrices[USDC]!.usdPrice));
  });

  it('asks 50 at a time; a failed batch is "not read", never "no price"; a price that is not positive is none', async () => {
    const list = mints(101);
    const { t, client } = priceClient((call, i) => (i === 1 ? { status: 500, body: {} } : { status: 200, body: Object.fromEntries(new URL(call.url).searchParams.get('ids')!.split(',').map((m, n) => [m, { usdPrice: n === 0 ? 0 : 2 }])) }));
    const prices = await client.prices(list);
    expect(t.calls.map((c) => new URL(c.url).searchParams.get('ids')!.split(',').length)).toEqual([50, 50, 1]);
    expect([prices.usd.size, prices.unanswered.size]).toEqual([49, 50]);
    const held = holdingsOf([{ address: addressFrom(1), mint: list[50], amount: 1_000_000n, decimals: 6, display: null } as never]);
    expect(jupiterValues(held[0]!.accounts, prices).rows.get(list[50]!)?.text).toBe(FALLBACK_TEXT.notRead);
  });

  it('only orders the quotes: the priced ones first, largest first, and nothing is skipped on them', async () => {
    const account = (n: number) => ({ address: addressFrom(n), mint: mints(3)[n], amount: 1_000_000n, decimals: 6, display: null, frozen: false, mintExtensions: [], accountExtensions: [], flags: [], condition: { kind: 'holding' } }) as never;
    const holdings = holdingsOf([0, 1, 2].map(account)).map((h) => valueHolding(h, UNCHECKED));
    const orderBy = new Map([[mints(3)[1]!, parseDecimal('0.01')], [mints(3)[2]!, parseDecimal('9')]]);
    const plan = planQuotes(holdings, { orderBy });
    expect(plan.jobs.map((j) => j.mint)).toEqual([mints(3)[2], mints(3)[1], mints(3)[0]]);
    expect(plan.skipped.size).toBe(0);
  });
});
