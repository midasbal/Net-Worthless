import { describe, expect, it } from 'vitest';

import { BREAKER, UPSTREAM } from '@core/constants';
import { createCoinGeckoClient } from '@server/clients/coingecko';

import { loadFixture } from './support/fixtures';
import { fixtureStep, START, testIo, timeoutError, type Step } from './support/upstream';

const KEY = 'test-cg-key-not-real';
const GOFX = 'GFX1ZjR2P15tmrSwow6FjyDYcEkoFb4p4gJCpLBjaxHD';
const UST = 'UST' as const;
const make = (steps: Parameters<typeof testIo>[0], options: { forceUnavailable?: boolean } = {}) => {
  const t = testIo(steps);
  return { t, cg: createCoinGeckoClient({ apiKey: KEY, io: t.io, ...options }) };
};
const fx = (name: string) => fixtureStep('coingecko', name);
const mintsOf = (name: string) => (loadFixture('coingecko', name).provenance.path.match(/multi\/([^/]+)$/) ?? [])[1]?.split(',') ?? [];
const poolOf = (name: string) => (loadFixture('coingecko', name).provenance.path.match(/pools\/([^/]+)\/ohlcv/) ?? [])[1] ?? '';
const tokenOf = (name: string) => String(loadFixture('coingecko', name).provenance.query['token']);

describe('CoinGecko client: the recorded answers', () => {
  it('tokens/multi: names, logos, exact prices, reserves and top pools; an unpriced token has null; the request is the Pro URL with the key header only', async () => {
    const mints = mintsOf('tokens-multi-top-pools');
    const { t, cg } = make([fx('tokens-multi-top-pools')]);
    const { read: tokens, unreadable, unlisted } = await cg.tokensMulti(mints);
    expect(tokens).toHaveLength(4);
    expect([unreadable, unlisted]).toEqual([[], []]);
    const gofx = tokens.find((x) => x.symbol === 'GOFX');
    expect(gofx).toMatchObject({ mint: GOFX, name: 'GooseFX', decimals: 9 });
    expect(gofx?.priceUsd?.toFixed()).toBe('0.00003546503384');
    expect(gofx?.imageUrl).toMatch(/^https:\/\/coin-images\.coingecko\.com\//);
    expect(gofx?.topPools.map((p) => p.createdAt)).toEqual(['2023-07-05T14:39:01Z']);
    expect(tokens.find((x) => x.symbol === 'ORCA')?.priceUsd).toBeNull();
    const call = t.calls[0];
    expect(call?.url).toBe(`${UPSTREAM.coingecko.origin}${UPSTREAM.coingecko.basePath}/onchain/networks/solana/tokens/multi/${mints.join(',')}?include=top_pools`);
    expect(call?.headers['x-cg-pro-api-key']).toBe(KEY);
    expect(call?.url).not.toContain(KEY);
  });

  it('token_price: exact decimal strings and the last-trade stamp', async () => {
    const mints = (loadFixture('coingecko', 'token-price-inactive-source').provenance.path.match(/token_price\/(.+)$/) ?? [])[1]?.split(',') ?? [];
    const { t, cg } = make([fx('token-price-inactive-source')]);
    const { read: prices } = await cg.tokenPrices(mints);
    const bbh = prices.find((p) => p.mint.startsWith('BBHxdV'));
    expect(bbh?.priceUsd?.toFixed()).toBe('1.2083003179');
    expect(bbh?.lastTradeAt).toBe(1792387003);
    expect(prices.find((p) => p.mint === GOFX)?.priceUsd?.toFixed()).toBe('0.0000354650338440066067194326430724');
    expect(t.calls[0]?.url).toContain('include_inactive_source=true&include_total_reserve_in_usd=true');
  });

  it('token info, the pool list (busiest first) and the SOL price', async () => {
    expect(await make([fx('token-info-gofx')]).cg.tokenInfo(GOFX)).toMatchObject({ mint: GOFX, holderCount: 5763, mintAuthority: 'no', freezeAuthority: 'yes' });
    const ust = (loadFixture('coingecko', 'token-pools-ust-page1').provenance.path.match(/tokens\/([^/]+)\/pools/) ?? [])[1] ?? '';
    const pools = make([fx('token-pools-ust-page1')]);
    const list = await pools.cg.tokenPools(ust);
    expect(list).toMatchObject({ state: 'ok' });
    expect(list.pools).toHaveLength(20);
    expect(pools.t.calls[0]?.url).toContain('page=1&sort=h24_volume_usd_liquidity_desc');
    const sol = await make([fx('simple-price-sol')]).cg.solPrice();
    expect(sol.doubleSourced).toBe(true);
    expect(sol.value.toFixed()).toBe(String((loadFixture<{ solana: { usd: number } }>('coingecko', 'simple-price-sol').response.body as { solana: { usd: number } }).solana.usd)); // the shortest string of the JSON number, exactly
    void UST;
  });

  it('maps the recorded 404 and the recorded error bodies to typed errors, without retrying them', async () => {
    const unknown = (loadFixture('coingecko', 'token-pools-unknown-404').provenance.path.match(/tokens\/([^/]+)\/pools/) ?? [])[1] ?? '';
    const { t, cg } = make([fx('token-pools-unknown-404')]);
    await expect(cg.tokenPools(unknown)).rejects.toMatchObject({ code: 'not_found', status: 404, counted: false });
    expect(t.calls).toHaveLength(1);
    for (const [name, code] of [['error-401-plan-restriction-10005', 'plan_restricted'], ['error-401-validation-holders-cap', 'validation'], ['error-400-validation-per-page', 'validation']] as const) {
      await expect(make([fx(name)]).cg.tokenInfo(GOFX)).rejects.toMatchObject({ code, counted: false });
    }
  });

  it('refuses inputs that are not valid before anything is sent', async () => {
    const { t, cg } = make([fx('simple-price-sol')]);
    await expect(cg.tokensMulti([])).rejects.toMatchObject({ code: 'validation' });
    await expect(cg.tokensMulti(['not-an-address'])).rejects.toMatchObject({ code: 'validation' });
    await expect(cg.tokensMulti(Array.from({ length: 31 }, (_, i) => `${GOFX.slice(0, 40)}${String(i).padStart(4, '1')}`))).rejects.toMatchObject({ code: 'validation' });
    await expect(cg.tokenPools(GOFX, 0)).rejects.toMatchObject({ code: 'validation' });
    expect(t.calls).toHaveLength(0);
  });
});

describe('CoinGecko client: hostile bodies are rejected whole', () => {
  it.each(['hostile-tokens-multi-names-and-numbers', 'hostile-tokens-multi-wrong-types', 'hostile-tokens-multi-malformed-json'])('%s is malformed_response, not counted, not retried', async (name) => {
    const { t, cg } = make([fx(name)]);
    await expect(cg.tokensMulti([GOFX])).rejects.toMatchObject({ code: 'malformed_response', counted: false });
    expect(t.calls).toHaveLength(1);
  });

  it('hostile candle rows are rejected', async () => {
    await expect(make([fx('hostile-ohlcv-rows')]).cg.poolOhlcvPage(poolOf('ohlcv-day-gofx-page0'), GOFX)).rejects.toMatchObject({ code: 'malformed_response' });
  });

  it('a valid body with a hostile name and logo is made inert: markup text stays text, bidi and control characters go, a foreign logo URL becomes null', async () => {
    const body = structuredClone(loadFixture<{ data: { attributes: Record<string, unknown> }[] }>('coingecko', 'tokens-multi-top-pools').response.body);
    const attributes = body?.data[0]?.attributes;
    if (!attributes) throw new Error('fixture shape');
    attributes['name'] = 'Free‮ SOL\u0000 <img src=x onerror=alert(1)>';
    attributes['image_url'] = 'https://evil.example/logo.png';
    const [token] = (await make([{ status: 200, body }]).cg.tokensMulti(mintsOf('tokens-multi-top-pools'))).read;
    expect(token?.name).toBe('Free SOL <img src=x onerror=alert(1)>');
    expect(token?.imageUrl).toBeNull();
  });
});

describe('CoinGecko client: OHLCV paging on the recorded pages', () => {
  const pages = (prefix: string, n: number): Step[] => Array.from({ length: n }, (_, i) => fx(`ohlcv-day-${prefix}-page${i}`));
  const created = (iso: string) => Math.floor(Date.parse(iso) / 1000);

  it.each([
    ['gofx', 6, '2023-07-05T14:39:01Z'],
    ['ust', 5, '2024-08-06T05:14:00Z'],
    ['rtx', 2, '2025-12-19T00:00:00Z'],
  ])('%s: pages to the creation day, each next request starts at the previous oldest candle (inclusive), the duplicate of every boundary is removed', async (prefix, count, createdAt) => {
    const { t, cg } = make(pages(prefix, count));
    const pool = poolOf(`ohlcv-day-${prefix}-page0`);
    const mint = tokenOf(`ohlcv-day-${prefix}-page0`);
    const history = await cg.poolOhlcvHistory(pool, mint, created(createdAt));
    expect(history.pages).toBe(count);
    expect(history.truncated).toBe(false);
    const stamps = history.candles.map((c) => c.timestamp);
    expect(new Set(stamps).size).toBe(stamps.length);
    expect(stamps).toEqual([...stamps].sort((a, b) => b - a));
    const recordedRows = pages(prefix, count).flatMap((s) => (s as ReturnType<typeof fx>).response.body as { data: { attributes: { ohlcv_list: number[][] } } }).flatMap((b) => b.data.attributes.ohlcv_list);
    expect(recordedRows.length - stamps.length).toBe(count - 1); // exactly one repeated candle per boundary
    const befores = t.calls.map((c) => new URL(c.url).searchParams.get('before_timestamp'));
    expect(befores[0]).toBeNull();
    for (let i = 1; i < count; i += 1) {
      const previous = (pages(prefix, count)[i - 1] as ReturnType<typeof fx>).response.body as { data: { attributes: { ohlcv_list: number[][] } } };
      expect(befores[i]).toBe(String(Math.min(...previous.data.attributes.ohlcv_list.map((r) => r[0] ?? Infinity))));
    }
    expect(new URL(t.calls[0]?.url ?? '').searchParams.get('token')).toBe(mint);
  });

  it('stops at the page cap and says the first day is "or earlier"', async () => {
    const { cg } = make(pages('gofx', 6));
    const history = await cg.poolOhlcvHistory(poolOf('ohlcv-day-gofx-page0'), tokenOf('ohlcv-day-gofx-page0'), created('2023-07-05T14:39:01Z'), 3);
    expect(history).toMatchObject({ pages: 3, truncated: true });
  });

  it('stops at an empty page', async () => {
    const { cg } = make([{ status: 200, body: { data: { attributes: { ohlcv_list: [] } } } }]);
    expect(await cg.poolOhlcvHistory(poolOf('ohlcv-day-gofx-page0'), tokenOf('ohlcv-day-gofx-page0'), null)).toMatchObject({ pages: 1, candles: [], truncated: false });
  });
});

describe('CoinGecko client: retries', () => {
  it('a 429 is retried after the time the upstream gave (retry-after), without touching the breaker', async () => {
    const { t, cg } = make([{ status: 429, headers: { 'retry-after': '2' }, body: {} }, fx('token-info-gofx')]);
    expect((await cg.tokenInfo(GOFX)).mint).toBe(GOFX);
    expect(t.sleeps).toEqual([2_000]);
    expect(cg.attempts()).toBe(2);
  });

  it('a 429 that persists ends as rate_limited after two retries and never counts toward the breaker', async () => {
    const { t, cg } = make([{ status: 429, body: {} }]);
    for (let i = 0; i < 4; i += 1) await expect(cg.tokenInfo(GOFX)).rejects.toMatchObject({ code: 'rate_limited', counted: false });
    expect(t.calls.filter((c) => c.url.includes('/simple/price'))).toHaveLength(0); // no probe: nothing counted
    expect(cg.unavailable()).toBe(false);
  });

  it('a 5xx or a timeout is retried once after a second, then reported', async () => {
    const { t, cg } = make([{ status: 503, body: {} }, fx('token-info-gofx')]);
    expect((await cg.tokenInfo(GOFX)).mint).toBe(GOFX);
    expect(t.sleeps).toEqual([1_000]);
    const down = make([timeoutError()]);
    await expect(down.cg.tokenInfo(GOFX)).rejects.toMatchObject({ code: 'timeout', counted: true });
    expect(down.t.calls).toHaveLength(2);
  });

  it('identical calls in flight at once make one request', async () => {
    const { t, cg } = make([fx('token-info-gofx')]);
    await Promise.all([cg.tokenInfo(GOFX), cg.tokenInfo(GOFX), cg.tokenInfo(GOFX)]);
    expect(t.calls).toHaveLength(1);
  });
});

describe('CoinGecko client: the circuit breaker (SPEC 11)', () => {
  const sol = fx('simple-price-sol');
  /** CoinGecko answers `bad` to everything while `state.down` is true, and the SOL price (or info) otherwise. */
  const flipping = (bad: Step) => {
    const state = { down: true };
    const route = (call: { url: string }): Step => (state.down ? bad : call.url.includes('/simple/price') ? sol : fx('token-info-gofx'));
    return { state, route };
  };
  const probes = (calls: readonly { url: string }[]) => calls.filter((c) => c.url.includes('/simple/price')).length;

  it('opens on the recorded authentication failure (invalid key): three failed calls, then the probe also fails; afterwards nothing is sent', async () => {
    const { state, route } = flipping(fx('error-401-invalid-key-fake'));
    const { t, cg } = make((call) => route(call));
    for (let i = 0; i < 3; i += 1) await expect(cg.tokenInfo(GOFX)).rejects.toMatchObject({ code: 'unauthorized', counted: true });
    expect(probes(t.calls)).toBe(1);
    expect(cg.unavailable()).toBe(true);
    const sent = t.calls.length;
    await expect(cg.tokenInfo(GOFX)).rejects.toMatchObject({ code: 'breaker_open' });
    expect(t.calls).toHaveLength(sent);
    expect(t.logs.map((l) => l.event)).toContain('breaker_open');
    void state;
  });

  it('also opens on the recorded missing-key body and on 403', async () => {
    for (const bad of [fx('error-401-missing-key'), { status: 403, body: {} }] as Step[]) {
      const { route } = flipping(bad);
      const { cg } = make((call) => route(call));
      for (let i = 0; i < 3; i += 1) await expect(cg.tokenInfo(GOFX)).rejects.toMatchObject({ counted: true });
      expect(cg.unavailable()).toBe(true);
    }
  });

  it('does not open on the recorded plan restriction, the recorded validation 401, a 400, a 404 or a 429, however many there are', async () => {
    for (const bad of [fx('error-401-plan-restriction-10005'), fx('error-401-validation-holders-cap'), fx('error-400-validation-per-page'), fx('token-pools-unknown-404'), { status: 429, body: {} }] as Step[]) {
      const { t, cg } = make([bad]);
      for (let i = 0; i < 6; i += 1) await expect(cg.tokenInfo(GOFX)).rejects.toMatchObject({ counted: false });
      expect(cg.unavailable()).toBe(false);
      expect(probes(t.calls)).toBe(0);
    }
  });

  it('runs its own probe before opening and does not open when the probe is healthy (a flaky patch, not an outage)', async () => {
    const { t, cg } = make((call) => (call.url.includes('/simple/price') ? sol : { status: 500, body: {} }));
    for (let i = 0; i < 3; i += 1) await expect(cg.tokenInfo(GOFX)).rejects.toMatchObject({ code: 'unavailable', counted: true });
    expect(probes(t.calls)).toBe(1);
    expect(cg.unavailable()).toBe(false);
  });

  it('counts a connection failure like a timeout (the probe confirms before anything opens)', async () => {
    const { cg } = make([new TypeError('fetch failed')]);
    for (let i = 0; i < 3; i += 1) await expect(cg.tokenInfo(GOFX)).rejects.toMatchObject({ code: 'network', counted: true });
    expect(cg.unavailable()).toBe(true);
  });

  it('while open, the first call after the interval runs the probe and recovers when it succeeds; before the interval nothing is sent', async () => {
    const { state, route } = flipping({ status: 503, body: {} });
    const { t, cg } = make((call) => route(call));
    for (let i = 0; i < 3; i += 1) await expect(cg.tokenInfo(GOFX)).rejects.toMatchObject({ counted: true });
    expect(cg.unavailable()).toBe(true);
    const sent = t.calls.length;
    t.advance(BREAKER.probeIntervalMs - 1);
    state.down = false;
    await expect(cg.tokenInfo(GOFX)).rejects.toMatchObject({ code: 'breaker_open' });
    expect(t.calls).toHaveLength(sent);
    t.advance(1);
    expect((await cg.tokenInfo(GOFX)).mint).toBe(GOFX);
    expect(cg.unavailable()).toBe(false);
    expect(t.logs.map((l) => l.event)).toContain('breaker_closed');
  });

  it('an unrecognised 401 is a validation error for an ordinary call, but counts when it answers the probe', async () => {
    const strange: Step = { status: 401, body: { status: { error_code: 4242, error_message: 'something new' } } };
    const { t, cg } = make((call) => (call.url.includes('/simple/price') ? strange : { status: 500, body: {} }));
    for (let i = 0; i < 3; i += 1) await expect(cg.tokenInfo(GOFX)).rejects.toMatchObject({ code: 'unavailable' });
    expect(cg.unavailable()).toBe(true);
    expect(probes(t.calls)).toBeGreaterThan(0);
    await expect(make([strange]).cg.tokenInfo(GOFX)).rejects.toMatchObject({ code: 'validation', counted: false });
  });

  it('the manual override fails every call fast and sends nothing', async () => {
    const { t, cg } = make([fx('token-info-gofx')], { forceUnavailable: true });
    await expect(cg.tokenInfo(GOFX)).rejects.toMatchObject({ code: 'breaker_open' });
    await expect(cg.solPrice()).rejects.toMatchObject({ code: 'breaker_open' });
    expect(t.calls).toHaveLength(0);
    expect(cg.unavailable()).toBe(true);
    void START;
  });

  it('logs carry no key, no address and no URL', async () => {
    const { t, cg } = make([{ status: 503, body: {} }, fx('token-info-gofx')]);
    await cg.tokenInfo(GOFX);
    const text = JSON.stringify(t.logs);
    expect(text).not.toContain(KEY);
    expect(text).not.toContain(GOFX);
    expect(text).not.toContain('http');
  });
});

describe('CoinGecko client: a malformed row is "data unreadable", never "unlisted" and never "no market"', () => {
  type Body = { data: { id: string; attributes: Record<string, unknown>; relationships?: { top_pools?: { data: { id: string }[] } } }[]; included?: { id: string; type: string; attributes: Record<string, unknown> }[] };
  const recordedMulti = (): Body => structuredClone(loadFixture<Body>('coingecko', 'tokens-multi-top-pools').response.body) as Body;
  const mints = mintsOf('tokens-multi-top-pools');
  const ORCA = mints.find((m) => m.startsWith('BBHxdV')) ?? '';

  it('a batch with one malformed token row keeps the other rows and marks that one unreadable (not unlisted, not priced)', async () => {
    const body = recordedMulti();
    const gofx = body.data.find((r) => r.attributes['address'] === GOFX);
    if (!gofx) throw new Error('fixture shape');
    gofx.attributes['decimals'] = 'nine';
    const { cg } = make([{ status: 200, body }]);
    const { read, unreadable, unlisted } = await cg.tokensMulti(mints);
    expect(unreadable).toEqual([GOFX]);
    expect(unlisted).toEqual([]);
    expect(read.map((t) => t.mint)).not.toContain(GOFX);
    expect(read).toHaveLength(3);
    expect(read.find((t) => t.mint === ORCA)?.priceUsd).toBeNull(); // a genuinely unpriced token is still "read", with no price
  });

  it('a requested mint that has no row is unlisted; a row for a mint nobody asked for is ignored even if malformed', async () => {
    const body = recordedMulti();
    body.data = body.data.filter((r) => r.attributes['address'] !== ORCA);
    const stranger = structuredClone(body.data[0] ?? ({} as Body['data'][number]));
    stranger.id = 'solana_So11111111111111111111111111111111111111112';
    stranger.attributes = { address: 'So11111111111111111111111111111111111111112', name: 5 };
    body.data.push(stranger);
    const { read, unreadable, unlisted } = await make([{ status: 200, body }]).cg.tokensMulti(mints);
    expect(unlisted).toEqual([ORCA]);
    expect(unreadable).toEqual([]);
    expect(read).toHaveLength(3);
  });

  it('a top pool that is malformed or missing makes its token unreadable, because its pool list cannot be trusted', async () => {
    const malformedPool = recordedMulti();
    const pool = malformedPool.included?.[0];
    if (!pool) throw new Error('fixture shape');
    pool.attributes['reserve_in_usd'] = { not: 'a decimal' };
    const first = await make([{ status: 200, body: malformedPool }]).cg.tokensMulti(mints);
    expect(first.unreadable).toHaveLength(1);
    expect(first.read).toHaveLength(3);
    const missingPool = recordedMulti();
    missingPool.included = [];
    const second = await make([{ status: 200, body: missingPool }]).cg.tokensMulti(mints);
    expect(second.unreadable).toHaveLength(3); // every token that names a top pool
    expect(second.read.map((t) => t.mint)).toEqual([ORCA]); // the one with no pool at all is unaffected
  });

  it('a row that cannot be attributed to any mint rejects the whole body (it could hide a requested mint)', async () => {
    const body = recordedMulti();
    body.data.push({ id: 'garbage', attributes: {} });
    await expect(make([{ status: 200, body }]).cg.tokensMulti(mints)).rejects.toMatchObject({ code: 'malformed_response' });
  });

  it('a structurally broken body is still rejected whole', async () => {
    for (const body of [{ data: { id: 'x' } }, { data: 'nope' }, { nothing: true }, null]) await expect(make([{ status: 200, body }]).cg.tokensMulti(mints), JSON.stringify(body)).rejects.toMatchObject({ code: 'malformed_response' });
  });

  it('token_price: one malformed price makes only that mint unreadable; an absent mint is unlisted', async () => {
    const body = structuredClone(loadFixture<{ data: { attributes: { token_prices: Record<string, unknown> } } }>('coingecko', 'token-price-inactive-source').response.body);
    if (!body) throw new Error('fixture');
    const requested = Object.keys(body.data.attributes.token_prices);
    body.data.attributes.token_prices[GOFX] = { not: 'a price' };
    const stranger = 'So11111111111111111111111111111111111111112';
    const { cg } = make([{ status: 200, body }]);
    const result = await cg.tokenPrices([...requested, stranger]);
    expect(result.unreadable).toEqual([GOFX]);
    expect(result.unlisted).toEqual([stranger]);
    expect(result.read).toHaveLength(requested.length - 1);
    await expect(make([{ status: 200, body: { data: { attributes: { token_prices: [] } } } }]).cg.tokenPrices(requested)).rejects.toMatchObject({ code: 'malformed_response' });
  });

  it('a pool list with one malformed row keeps the others and says it is unreadable (so it can never mean "no market")', async () => {
    const body = structuredClone(loadFixture<{ data: { attributes: Record<string, unknown> }[] }>('coingecko', 'token-pools-ust-page1').response.body);
    if (!body) throw new Error('fixture');
    const row = body.data[3];
    if (!row) throw new Error('fixture shape');
    row.attributes['address'] = 42;
    const ust = (loadFixture('coingecko', 'token-pools-ust-page1').provenance.path.match(/tokens\/([^/]+)\/pools/) ?? [])[1] ?? '';
    const list = await make([{ status: 200, body }]).cg.tokenPools(ust);
    expect(list).toMatchObject({ state: 'unreadable', unreadableRows: 1 });
    expect(list.pools).toHaveLength(19);
    await expect(make([{ status: 200, body: { data: 'nope' } }]).cg.tokenPools(ust)).rejects.toMatchObject({ code: 'malformed_response' });
  });
});
