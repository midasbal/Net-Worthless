// R-N2, candidate 2: what CoinGecko's list of coins says about a holding. The list is a recording of the live answer (trimmed to the
// entries these tests use); the holdings are the recorded wallets'. Offline.
import { describe, expect, it } from 'vitest';

import { createEnrichment } from '@client/enrichment';
import type { Mint } from '@core/address';
import { classify } from '@core/classify';
import { COIN_INDEX } from '@core/constants';
import { createCoinGeckoStatus } from '@core/fallback';
import { evidenceFor, renderFact } from '@core/evidence';
import type { Listing } from '@core/listings';
import type { MarketReading } from '@core/market';
import { parseDecimal } from '@core/money';
import { coinListSchema } from '@server/clients/coingecko-schemas';
import { createCoinGeckoClient } from '@server/clients/coingecko';
import { createCoinIndex, matchKey, type HeldToken } from '@server/coin-index';

import { jsonOf, makeApi, request } from './support/api';
import { loadFixture } from './support/fixtures';
import { pricedWallets } from './support/recorded-wallets';
import { addressFrom } from './support/token-bytes';
import { fixtureStep, testIo, type Step } from './support/upstream';

const ORCA = 'orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE';
const FAKE_ORCA = 'BBHxdVbZTKUWTBqQErdv1tSDdUnYcQX5uoH7KvnDto5x';
const list = () => loadFixture('coingecko', 'coins-list-solana').response.body as { id: string; symbol: string; name: string; platforms: Record<string, string> }[];
const coinList = () => fixtureStep('coingecko', 'coins-list-solana');
/** Waits until a background step has happened (never longer than ten seconds), instead of for a fixed time. */
const until = async (done: () => boolean) => {
  for (let i = 0; i < 2000 && !done(); i += 1) await new Promise((r) => setTimeout(r, 5));
};
const tokenOf = (mint: string, symbol: string, name: string): HeldToken => ({ mint, symbol, name });

async function loaded(coins: Step = coinList()) {
  const t = testIo([coins]);
  const cg = createCoinGeckoClient({ apiKey: 'test-cg-key-not-real', io: t.io });
  return { t, cg, coins: await cg.solanaCoins() };
}

// ---- the list ---------------------------------------------------------------------------------------------------------

describe("CoinGecko's list of coins, as the client reads it", () => {
  it('asks one request for it, with the key in the header only; keeps the coins with a Solana address, and an id only if it is a plain slug', async () => {
    const { t, coins } = await loaded();
    expect(t.calls).toHaveLength(1);
    expect(t.calls[0]?.url).toBe('https://pro-api.coingecko.com/api/v3/coins/list?include_platform=true');
    expect(t.calls[0]?.url).not.toContain('test-cg-key');
    const onSolana = list().filter((c) => typeof c.platforms['solana'] === 'string');
    expect(coins).toHaveLength(onSolana.length);
    expect(coins.find((c) => c.mint === ORCA)).toMatchObject({ id: 'orca', name: 'Orca', symbol: 'orca' });
    // Four coins on Solana have an id with an underscore: they are kept, without an id to link to.
    expect(coins.filter((c) => c.id === null)).toHaveLength(4);
  });

  it('is not read when it is not a list, holds no Solana coin, or is far too large', () => {
    for (const body of [{}, 'x', null, [], [{ id: 'bitcoin', symbol: 'btc', name: 'Bitcoin', platforms: { '': '' } }], [{ id: 'x', symbol: 'x', name: 'x', platforms: { solana: 'not an address' } }]]) expect(coinListSchema.safeParse(body).success).toBe(false);
    expect(coinListSchema.safeParse(new Array(COIN_INDEX.maxCoins + 1).fill({})).success).toBe(false);
  });

  it('counts toward the breaker like any call: three failures, then the probe', async () => {
    const t = testIo((call) => (call.url.includes('/tokens/multi/') ? { status: 500, body: {} } : { status: 500, body: {} }));
    const cg = createCoinGeckoClient({ apiKey: 'test-cg-key-not-real', io: t.io });
    for (let i = 0; i < 3; i += 1) await cg.solanaCoins().catch(() => undefined);
    expect(cg.unavailable()).toBe(true);
  });
});

// ---- the index --------------------------------------------------------------------------------------------------------

describe('the index and its matches', () => {
  const index = async () => {
    const { coins } = await loaded();
    const i = createCoinIndex({ load: async () => coins, clock: { now: () => 1 } });
    i.warm();
    await new Promise((r) => setTimeout(r, 5));
    return i;
  };

  it('an exact mint: "listed", with the coin’s name and id', async () => {
    expect((await index()).lookup([tokenOf(ORCA, 'ORCA', 'Orca')])).toEqual([{ mint: ORCA, listed: { name: 'Orca', id: 'orca' } }]);
  });

  it('the recorded fake ORCA: another mint is listed under the same symbol and name', async () => {
    expect((await index()).lookup([tokenOf(FAKE_ORCA, 'ORCA', 'Orca')])).toEqual([{ mint: FAKE_ORCA, other: { name: 'Orca', symbol: 'orca', id: 'orca', mint: ORCA } }]);
  });

  it('a symbol and nothing more is no match: one of the five recorded false matches shows nothing', async () => {
    const { wallets } = await pricedWallets();
    const frag = wallets.many.valued.find((h) => h.reading.marketData === 'read' && h.reading.token.symbol === 'FRAG')!;
    const reading = frag.reading as Extract<MarketReading, { marketData: 'read' }>;
    // CoinGecko lists "frags.fun Game" under FRAG; this is Fragmetric.
    expect(list().some((c) => c.symbol === 'frag' && c.name === 'frags.fun Game')).toBe(true);
    expect((await index()).lookup([tokenOf(frag.mint, reading.token.symbol, reading.token.name)])).toEqual([]);
  });

  it('nothing is said without a name and a symbol: a token CoinGecko gave neither can only match by its mint', async () => {
    expect((await index()).lookup([tokenOf(FAKE_ORCA, '', ''), tokenOf(FAKE_ORCA, 'ORCA', ''), tokenOf(FAKE_ORCA, '', 'Orca'), tokenOf(addressFrom(5), '!!', '--')])).toEqual([]);
  });

  it('the recorded wallets: which holdings are listed coins, and which have another mint listed under their name', async () => {
    const { wallets } = await pricedWallets();
    const i = await index();
    const tokensOf = (id: 'tidy' | 'many' | 't22') => wallets[id].valued.map((h) => tokenOf(h.mint, h.reading.marketData === 'read' ? h.reading.token.symbol : '', h.reading.marketData === 'read' ? h.reading.token.name : ''));
    const found = (id: 'tidy' | 'many' | 't22') => i.lookup(tokensOf(id))!;
    expect(['tidy', 'many', 't22'].map((id) => found(id as 'tidy').filter((r) => r.listed).length)).toEqual([9, 57, 4]);
    expect(['tidy', 'many', 't22'].map((id) => found(id as 'tidy').filter((r) => r.other).length)).toEqual([0, 5, 0]);
    const name = new Map(tokensOf('many').map((t) => [t.mint, t.symbol]));
    expect(found('many').filter((r) => r.other).map((r) => name.get(r.mint)).sort()).toEqual(['DogeAI', 'ORCA', 'PUMPCAT', 'VALOR', 'manlet']);
    // PUMPCAT and "PUMP CAT" are one name only once spaces are set aside: the fact names what CoinGecko lists and claims no equality.
    const pumpcat = found('many').find((r) => name.get(r.mint) === 'PUMPCAT')!;
    expect(pumpcat.other).toMatchObject({ name: 'PUMP CAT', symbol: 'pumpcat' });
    expect(renderFact({ id: 'other-listing', name: pumpcat.other!.name, symbol: pumpcat.other!.symbol, mint: pumpcat.other!.mint }).text).toMatch(/^CoinGecko lists a different token as PUMP CAT \(PUMPCAT\), at \w{4}\u2026\w{4}$/);
  });

  it('with several others under the name, the lowest address is the one said, so a wallet reads the same each time', async () => {
    const coins = [
      { id: 'two', symbol: 'ABC' as never, name: 'Abc Coin' as never, mint: addressFrom(9) as Mint },
      { id: 'one', symbol: 'ABC' as never, name: 'ABC coin' as never, mint: addressFrom(3) as Mint },
    ];
    const i = createCoinIndex({ load: async () => coins, clock: { now: () => 1 } });
    i.warm();
    await new Promise((r) => setTimeout(r, 5));
    const lowest = [addressFrom(3), addressFrom(9)].sort()[0]!;
    expect(i.lookup([tokenOf(addressFrom(7), 'abc', 'Abc  Coin!')])).toEqual([{ mint: addressFrom(7), other: { name: lowest === addressFrom(3) ? 'ABC coin' : 'Abc Coin', symbol: 'ABC', id: lowest === addressFrom(3) ? 'one' : 'two', mint: lowest } }]);
  });

  it('compares letters and digits only, with compatibility forms and case folded', () => {
    expect([matchKey('Orca'), matchKey('ORCA!'), matchKey('ｏｒｃａ'), matchKey('PUMP CAT'), matchKey(' - ')]).toEqual(['orca', 'orca', 'orca', 'pumpcat', '']);
  });
});

describe('hostile text from the list', () => {
  it('is sanitised and stays text; a name that is only marks matches nothing', async () => {
    const hostile = [
      { id: 'evil', symbol: 'EVIL', name: '<img src=x onerror=alert(1)>‮​Free SOL\u0000', platforms: { solana: addressFrom(40) } },
      { id: 'long', symbol: 'LONG', name: 'x'.repeat(500), platforms: { solana: addressFrom(41) } },
      { id: 'marks', symbol: '!!', name: '---', platforms: { solana: addressFrom(42) } },
    ];
    const { coins } = await loaded({ status: 200, body: hostile });
    const [evil, long] = [coins[0]!, coins[1]!];
    expect(evil.name).toBe('<img src=x onerror=alert(1)>Free SOL');
    expect(Array.from(long.name)).toHaveLength(64);
    const index = createCoinIndex({ load: async () => coins, clock: { now: () => 1 } });
    index.warm();
    await new Promise((r) => setTimeout(r, 5));
    expect(index.lookup([tokenOf(addressFrom(1), '!!', '---')])).toEqual([]);
    expect(index.lookup([tokenOf(addressFrom(40), '', '')])).toEqual([{ mint: addressFrom(40), listed: { name: evil.name, id: 'evil' } }]);
  });
});

// ---- when the index is there ------------------------------------------------------------------------------------------

describe('loading, refreshing and not being ready', () => {
  const clock = { t: 1_800_000_000_000 };
  const harness = (outcomes: ('ok' | 'fail')[]) => {
    const calls: number[] = [];
    let release: (() => void) | null = null;
    const index = createCoinIndex({
      clock: { now: () => clock.t },
      load: () => {
        calls.push(clock.t);
        const outcome = outcomes.shift() ?? 'ok';
        return new Promise((resolve, reject) => {
          release = () => (outcome === 'ok' ? resolve([{ id: 'orca', symbol: 'ORCA' as never, name: 'Orca' as never, mint: ORCA as Mint }]) : reject(new Error('down')));
        });
      },
    });
    const settle = async () => {
      release?.();
      await new Promise((r) => setTimeout(r, 0));
    };
    return { index, calls, settle };
  };
  const ask = (i: ReturnType<typeof harness>['index']) => i.lookup([tokenOf(ORCA, 'ORCA', 'Orca')]);

  it('answers at once with nothing while loading, starts one load however often it is asked, and answers when loaded', async () => {
    const h = harness(['ok']);
    expect([ask(h.index), ask(h.index), ask(h.index)]).toEqual([null, null, null]);
    expect(h.calls).toHaveLength(1);
    await h.settle();
    expect(ask(h.index)).toEqual([{ mint: ORCA, listed: { name: 'Orca', id: 'orca' } }]);
    expect(h.calls).toHaveLength(1);
  });

  it('refreshes after six hours (one at a time) and keeps answering from the old index meanwhile', async () => {
    const h = harness(['ok', 'ok']);
    ask(h.index);
    await h.settle();
    clock.t += COIN_INDEX.refreshMs;
    expect(ask(h.index)).not.toBeNull();
    ask(h.index);
    expect(h.calls).toHaveLength(2);
    await h.settle();
  });

  it('after a failed load tries again only after the pause; an index older than a day is dropped', async () => {
    const h = harness(['fail', 'ok']);
    expect(ask(h.index)).toBeNull();
    await h.settle();
    clock.t += COIN_INDEX.retryMs - 1;
    ask(h.index);
    expect(h.calls).toHaveLength(1);
    clock.t += 1;
    ask(h.index);
    expect(h.calls).toHaveLength(2);
    await h.settle();
    expect(ask(h.index)).not.toBeNull();
    // Refreshes keep failing for a day: nothing is said rather than something stale.
    const stale = harness(['ok', 'fail', 'fail', 'fail']);
    ask(stale.index);
    await stale.settle();
    for (let i = 0; i < 3; i += 1) {
      clock.t += COIN_INDEX.refreshMs;
      ask(stale.index);
      await stale.settle();
    }
    clock.t += COIN_INDEX.maxAgeMs - 3 * COIN_INDEX.refreshMs;
    expect(ask(stale.index)).toBeNull();
  });
});

// ---- the route and the browser ----------------------------------------------------------------------------------------

describe('the listings route', () => {
  const body = (tokens: object[]) => request('POST', '/api/cg/listings', { tokens });
  const fake = { mint: FAKE_ORCA, symbol: 'ORCA', name: 'Orca' };

  it('answers "not ready" at once without waiting, makes no upstream call of its own, and answers from the index once it is loaded', async () => {
    const api = makeApi({ coingecko: () => fixtureStep('coingecko', 'coins-list-solana') });
    const first = await jsonOf(await api.routes.listings(body([fake])));
    expect(first.result).toEqual({ ready: false, results: [] });
    for (let i = 0; i < 2000 && !((await jsonOf(await api.routes.listings(body([fake])))).result as { ready: boolean }).ready; i += 1) await new Promise((r) => setTimeout(r, 5));
    expect(api.upstreamCalls).toHaveLength(1);
    const second = await jsonOf(await api.routes.listings(body([fake, { mint: ORCA, symbol: 'ORCA', name: 'Orca' }])));
    expect(second.result).toEqual({ ready: true, results: [{ mint: FAKE_ORCA, other: { name: 'Orca', symbol: 'orca', id: 'orca', mint: ORCA } }, { mint: ORCA, listed: { name: 'Orca', id: 'orca' } }] });
    for (let i = 0; i < 5; i += 1) await api.routes.listings(body([fake]));
    expect(api.upstreamCalls).toHaveLength(1);
  });

  it('pricing a wallet starts the load, so it is usually there when the browser asks', async () => {
    const api = makeApi({ coingecko: (_b, call) => (call.url.includes('/coins/list') ? fixtureStep('coingecko', 'coins-list-solana') : { status: 200, body: { data: [], included: [] } }) });
    await api.routes.tokens(request('POST', '/api/cg/tokens', { mints: [FAKE_ORCA] }));
    for (let i = 0; i < 2000 && !((await jsonOf(await api.routes.listings(body([fake])))).result as { ready: boolean }).ready; i += 1) await new Promise((r) => setTimeout(r, 5));
    expect(api.upstreamCalls.filter((c) => c.url.includes('/coins/list'))).toHaveLength(1);
    expect((await jsonOf(await api.routes.listings(body([fake])))).result).toMatchObject({ ready: true });
  });

  it('says CoinGecko is unavailable while the breaker is open, and sends nothing', async () => {
    const api = makeApi({}, { forceUnavailable: true });
    const answer = await jsonOf(await api.routes.listings(body([fake])));
    expect(answer.error?.code).toBe('coingecko_unavailable');
    expect(api.upstreamCalls).toHaveLength(0);
  });

  it('refuses what is not its shape: no tokens, more than fifty, a field it does not know, a query', async () => {
    const api = makeApi({});
    const tokens = Array.from({ length: 51 }, (_, i) => ({ mint: addressFrom(i + 1), symbol: 'X', name: 'X' }));
    for (const response of [await api.routes.listings(body([])), await api.routes.listings(body(tokens)), await api.routes.listings(body([{ ...fake, extra: 1 }])), await api.routes.listings(request('POST', '/api/cg/listings?x=1', { tokens: [fake] })), await api.routes.listings(body([{ mint: 'nope', symbol: 'X', name: 'X' }]))]) expect(response.status).toBe(400);
    expect(api.upstreamCalls).toHaveLength(0);
  });
});

describe('the browser asks for the listings', () => {
  function app(coins: () => Step) {
    const api = makeApi({ coingecko: (_b, call) => (call.url.includes('/coins/list') ? coins() : { status: 500, body: {} }) });
    const status = createCoinGeckoStatus();
    const asked: string[] = [];
    let sleeps = 0;
    const enrichment = createEnrichment({
      fetch: (async (input: string, init?: RequestInit) => {
        asked.push(String(input));
        return api.routes.listings(new Request(`https://app.test${String(input)}`, { ...init, headers: { 'content-type': 'application/json' } }));
      }) as never,
      clock: api.t.io.clock,
      sleep: async () => {
        sleeps += 1;
        await new Promise((r) => setTimeout(r, 10));
      },
      random: () => 0.5,
      status,
    });
    return { api, status, enrichment, asked, sleeps: () => sleeps };
  }
  const reading = (symbol: string, name: string): MarketReading => ({ marketData: 'read', fetchedAt: 0, token: { name: name as never, symbol: symbol as never, imageUrl: null, decimals: 6, totalReserveUsd: null, volume24hUsd: null, topPools: [] }, price: null });
  const readings = new Map<string, MarketReading>([[FAKE_ORCA, reading('ORCA', 'Orca')], [ORCA, reading('ORCA', 'Orca')], [addressFrom(8), { marketData: 'unlisted', fetchedAt: 0 }]]);

  it('answers at once; while the index loads it is not ready, and the screen’s callback gets the results when it is', async () => {
    const a = app(coinList);
    const found: ReadonlyMap<string, Listing>[] = [];
    const first = await a.enrichment.listings(readings, (map) => found.push(map));
    expect([first.ready, first.listings.size]).toEqual([false, 0]);
    await until(() => found.length > 0);
    expect(found).toHaveLength(1);
    expect(found[0]?.get(FAKE_ORCA)).toMatchObject({ kind: 'other', name: 'Orca', symbol: 'orca', id: 'orca', mint: ORCA });
    expect(found[0]?.get(ORCA)).toMatchObject({ kind: 'listed', name: 'Orca', id: 'orca' });
    expect(found[0]?.has(addressFrom(8))).toBe(false);
    expect(a.asked.every((url) => url === '/api/cg/listings')).toBe(true);
  });

  it('with no callback it asks once and says not ready; asked again later it has the answer', async () => {
    const a = app(coinList);
    expect((await a.enrichment.listings(readings)).ready).toBe(false);
    let later = await a.enrichment.listings(readings);
    for (let i = 0; i < 2000 && !later.ready; i += 1) {
      await new Promise((r) => setTimeout(r, 5));
      later = await a.enrichment.listings(readings);
    }
    expect([later.ready, later.listings.size]).toEqual([true, 2]);
    expect(a.sleeps()).toBe(0);
  });

  it('gives up quietly when the index never loads: no callback, no more than the polls', async () => {
    const a = app(() => ({ status: 500, body: {} }));
    let called = 0;
    await a.enrichment.listings(readings, () => (called += 1));
    await until(() => a.sleeps() >= COIN_INDEX.polls);
    await new Promise((r) => setTimeout(r, 30));
    expect([called, a.sleeps()]).toEqual([0, COIN_INDEX.polls]);
  });

  it('in fallback it asks nothing and shows nothing, and a coingecko_unavailable answer is learned', async () => {
    const a = app(coinList);
    a.status.failed('coingecko_unavailable');
    expect(await a.enrichment.listings(readings, () => undefined)).toEqual({ ready: false, listings: new Map() });
    expect(a.asked).toHaveLength(0);
    const b = app(coinList);
    const forced = makeApi({}, { forceUnavailable: true });
    const learner = createEnrichment({ fetch: ((input: string, init?: RequestInit) => forced.routes.listings(new Request(`https://app.test${String(input)}`, { ...init, headers: { 'content-type': 'application/json' } }))) as never, clock: forced.t.io.clock, sleep: async () => {}, random: () => 0.5, status: b.status });
    await learner.listings(readings);
    expect(b.status.state().unavailable).toBe(true);
  });
});

// ---- the facts --------------------------------------------------------------------------------------------------------

describe('the two facts on a row', () => {
  const account = { address: addressFrom(1), mint: addressFrom(100), amount: 1_000_000n, decimals: 6, display: null, frozen: false, isNative: false, lamports: 2_039_280n, mintExtensions: [], accountExtensions: [], flags: [], condition: { kind: 'holding' } } as never;
  const read = (priceUsd: string): MarketReading => ({ marketData: 'read', fetchedAt: 0, token: { name: 'Orca' as never, symbol: 'ORCA' as never, imageUrl: null, decimals: 6, totalReserveUsd: null, volume24hUsd: null, topPools: [] }, price: { usd: parseDecimal(priceUsd), status: 'current', lastTradeAt: 0 } });
  /** Sells at 9 SOL a token: for a listed value of $100 a gap of 46%, for $540 none. */
  const row = (listedUsd: string, listing: Listing | undefined) => {
    const readings = new Map([[addressFrom(100), read(listedUsd)]]);
    const quotes = new Map([[addressFrom(100), { kind: 'ok', sellable: 9_000_000n, quotedOut: 9_000_000n, priceImpact: null, quotedAt: 0, approximate: false } as never]]);
    const holding = classify([account], readings, quotes).holdings[0]!;
    return evidenceFor({ holding, solUsd: parseDecimal('60'), info: undefined, listing, nowMs: 0 }).line;
  };
  const listed: Listing = { kind: 'listed', name: 'Orca' as never, id: 'orca' };
  const other: Listing = { kind: 'other', name: 'Orca' as never, symbol: 'orca' as never, id: 'orca', mint: ORCA };

  it('"listed" on a row that already has a line, with a link to the coin; a quiet row stays quiet', () => {
    expect(row('100', listed).find((f) => f.id === 'listed-coin')).toEqual({ id: 'listed-coin', source: 'coingecko', text: 'CoinGecko lists this token as Orca', link: { kind: 'coin', target: 'orca', label: 'Check this coin on CoinGecko' } });
    expect(row('0.55', listed)).toEqual([]);
  });

  it('"a different token" is on every row, plain ones included, and says the other address shortened', () => {
    for (const price of ['100', '0.55']) expect(row(price, other).find((f) => f.id === 'other-listing')).toEqual({ id: 'other-listing', source: 'coingecko', text: 'CoinGecko lists a different token as Orca (ORCA), at orca…ktZE', link: { kind: 'coin', target: 'orca', label: 'Check this coin on CoinGecko' } });
  });

  it('with no id there is no link; with no listing or no name there is no fact', () => {
    expect(row('100', { ...listed, id: null }).find((f) => f.id === 'listed-coin')?.link).toBeUndefined();
    expect(row('100', { ...other, id: null }).find((f) => f.id === 'other-listing')?.link).toBeUndefined();
    expect(row('100', undefined).map((f) => f.id)).not.toContain('listed-coin');
    expect(row('100', { ...listed, name: '' as never }).map((f) => f.id)).not.toContain('listed-coin');
  });
});
