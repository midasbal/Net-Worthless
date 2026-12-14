// R3.1: the pool lister, the pager and the record's facts. The recorded GOFX, UST and RTX pages walked by the real browser client
// through our routes and the CoinGecko client; then one rule per case with made-up candles.
import { describe, expect, it } from 'vitest';

import { createMarketRecords, type MarketRecord } from '@client/market-record';
import { HISTORY_FLOOR, marketFacts, pagingStep, poolsToCheck, type DayCandle, type PoolHistory, type PoolRef } from '@core/market-record';
import { parseDecimal } from '@core/money';

import { makeApi } from './support/api';
import { loadFixture } from './support/fixtures';
import { addressFrom } from './support/token-bytes';

const DAY = 86_400;
const NOW = Date.parse('2026-12-07T12:00:00Z');
const TODAY = Date.parse('2026-12-07T00:00:00Z') / 1000;
const ago = (days: number) => TODAY - days * DAY;
const seconds = (iso: string) => Math.floor(Date.parse(iso) / 1000);
const MINT = addressFrom(1);
const pool = (n: number) => addressFrom(100 + n);

type Row = [number, number, number, number, number, number];
const row = (timestamp: number, close = 1, volume = 100): Row => [timestamp, close, close, close, close, volume];

interface Upstream {
  /** Pool address to its creation time (ISO), in the list's order. */
  readonly pools?: readonly (readonly [string, string | null])[];
  /** A pool's page for a `before` (undefined: page 0). */
  readonly page?: (pool: string, before: number | undefined) => Row[] | { status: number };
}

function world(upstream: Upstream) {
  let now = NOW;
  const asked: string[] = [];
  const api = makeApi({
    coingecko: (_body, call) => {
      const url = new URL(call.url);
      if (url.pathname.endsWith('/pools')) {
        asked.push('list');
        if (!upstream.pools) return { status: 404, body: {} };
        return { status: 200, body: { data: upstream.pools.map(([address, created]) => ({ attributes: { address, name: 'P', pool_created_at: created } })) } };
      }
      if (!url.pathname.endsWith('/ohlcv/day')) return { status: 500, body: {} };
      expect(url.searchParams.get('token')).not.toBeNull();
      const address = url.pathname.split('/pools/')[1]!.split('/')[0]!;
      const before = url.searchParams.get('before_timestamp');
      asked.push(`${address} ${before ?? 'newest'}`);
      const answer = upstream.page!(address, before === null ? undefined : parseInt(before, 10));
      return Array.isArray(answer) ? { status: 200, body: { data: { attributes: { ohlcv_list: answer } } } } : { status: answer.status, body: {} };
    },
  });
  const fetch = (input: string | URL, init?: RequestInit) => {
    const request = new Request(`https://app.test${String(input)}`, init);
    return String(input).startsWith('/api/cg/token-pools') ? api.routes.tokenPools(request) : api.routes.poolOhlcv(request);
  };
  const records = createMarketRecords({ fetch, clock: { now: () => now }, sleep: async () => {}, random: () => 0.5 });
  return { records, asked, api, pass: (ms: number) => void (now += ms) };
}
const read = (r: MarketRecord) => {
  if (r.state !== 'read') throw new Error(`state ${r.state}`);
  return r;
};

// ---- the recorded pages ---------------------------------------------------------------------------------------------

const fixtureRows = (name: string) => (loadFixture('coingecko', name).response.body as { data: { attributes: { ohlcv_list: Row[] } } }).data.attributes.ohlcv_list;
const recorded = (token: string, count: number) => {
  const names = Array.from({ length: count }, (_, i) => `ohlcv-day-${token}-page${i}`);
  const first = loadFixture('coingecko', names[0]!).provenance;
  const address = first.path.split('/pools/')[1]!.split('/')[0]!;
  const mint = (first.query as Record<string, string>)['token']!;
  const byBefore = new Map(names.map((name) => [(loadFixture('coingecko', name).provenance.query as Record<string, string>)['before_timestamp'], fixtureRows(name)]));
  return { address, mint, rows: names.flatMap(fixtureRows), page: (_pool: string, before: number | undefined) => byBefore.get(before === undefined ? undefined : String(before)) ?? { status: 400 } };
};

describe('the recorded GOFX, UST and RTX histories', () => {
  it.each([
    ['gofx', 6, '2023-07-05T14:39:01Z'],
    ['ust', 5, '2024-08-06T05:14:00Z'],
    ['rtx', 2, '2025-12-19T00:00:00Z'],
  ])('%s pages to its creation, one repeated candle removed at every boundary', async (token, count, created) => {
    const history = recorded(token, count);
    const w = world({ pools: [[history.address, created]], page: history.page });
    const record = read(await w.records.record(history.mint, 'full'));
    expect(record.pages).toEqual([count]);
    expect(record.calls).toBe(count + 1);
    // Each older page starts at the previous page's oldest candle, which it repeats.
    const stamps = history.rows.map((r) => r[0]);
    expect(stamps.length - new Set(stamps).size).toBe(count - 1);
    const befores = w.asked.slice(2).map((a) => parseInt(a.split(' ')[1]!, 10));
    expect(befores).toHaveLength(count - 1);
    for (const before of befores) expect(stamps.filter((t) => t === before)).toHaveLength(2);
    expect(record.facts.tradingDays).toBe(new Set(history.rows.filter((r) => r[5] > 0).map((r) => r[0])).size);
    expect(record.facts.firstTrade).toEqual({ day: Math.min(...stamps), orEarlier: false });
    expect(Math.min(...stamps)).toBeLessThanOrEqual(seconds(created) + DAY);
    const { facts } = record;
    expect({
      first: new Date(facts.firstTrade!.day * 1000).toISOString().slice(0, 10),
      last: new Date(facts.lastTrade! * 1000).toISOString().slice(0, 10),
      days: facts.tradingDays,
      recent: [facts.recent.volumeUsd.toFixed(0), facts.recent.days],
      peak: [facts.peak!.closeUsd.toPrecision(3), new Date(facts.peak!.to * 1000).toISOString().slice(0, 10), facts.peak!.days],
      highestClose: [facts.highestClose!.closeUsd.toPrecision(3), new Date(facts.highestClose!.day * 1000).toISOString().slice(0, 10)],
      below: facts.sincePeak!.belowPercent.toFixed(1),
    }).toMatchSnapshot();
  });

  it('stops at the caps and says "or earlier": 8 pages a pool, 12 a token, page 0 of every pool first', async () => {
    // Two pools that never end: each older page is 183 days further back.
    const endless = (_pool: string, before: number | undefined) => {
      const newest = before ?? TODAY;
      return Array.from({ length: 183 }, (_, i) => row(newest - i * DAY));
    };
    const two = world({ pools: [[pool(1), null], [pool(2), null], [pool(3), null]], page: endless });
    const record = read(await two.records.record(MINT, 'full'));
    expect([record.calls, record.pages, record.facts.firstTrade!.orEarlier, record.pools]).toEqual([13, [6, 6], true, { listed: 3, more: false, checked: 2 }]);
    expect(two.asked.slice(1, 5).map((a) => a.split(' ')[0])).toEqual([pool(1), pool(2), pool(1), pool(2)]);
    const one = world({ pools: [[pool(1), null]], page: endless });
    expect(read(await one.records.record(MINT, 'full')).pages).toEqual([8]);
  });
});

// ---- paging steps and pool choice -------------------------------------------------------------------------------------

const candle = (timestamp: number, close = '1', volume = '100'): DayCandle => ({ timestamp, close: parseDecimal(close), volumeUsd: parseDecimal(volume) });

describe('when an older page is asked for', () => {
  it('until the creation day plus one, or until CoinGecko has nothing older', () => {
    expect(pagingStep([candle(ago(1)), candle(ago(100))], undefined, ago(400))).toEqual({ done: false, before: ago(100) });
    expect(pagingStep([candle(ago(399))], ago(100), ago(400))).toEqual({ done: true, startReached: true });
    expect(pagingStep([], undefined, ago(400))).toEqual({ done: true, startReached: true });
    // Only the repeated candle: nothing older exists.
    expect(pagingStep([candle(ago(100))], ago(100), ago(400))).toEqual({ done: true, startReached: true });
  });

  it('a pool older than CoinGecko’s history (September 2021) is never shown whole', () => {
    expect(pagingStep([candle(HISTORY_FLOOR + 3 * DAY)], HISTORY_FLOOR + 3 * DAY, HISTORY_FLOOR - 200 * DAY)).toEqual({ done: true, startReached: false });
    expect(pagingStep([], HISTORY_FLOOR + DAY, null)).toEqual({ done: true, startReached: false });
  });

  it('full mode reads the two busiest; the gate reads all of them, and only if six or fewer', () => {
    const pools: PoolRef[] = Array.from({ length: 7 }, (_, i) => ({ address: pool(i), createdAt: null }));
    expect(poolsToCheck({ pools, more: false }, 'full')).toEqual(pools.slice(0, 2));
    expect(poolsToCheck({ pools: pools.slice(0, 6), more: false }, 'recent')).toHaveLength(6);
    expect(poolsToCheck({ pools, more: false }, 'recent')).toBeNull();
    expect(poolsToCheck({ pools: pools.slice(0, 3), more: true }, 'recent')).toBeNull();
  });
});

// ---- the facts ------------------------------------------------------------------------------------------------------

const history = (n: number, candles: DayCandle[], patch: Partial<PoolHistory> = {}): PoolHistory => ({ pool: { address: pool(n), createdAt: ago(900) }, candles: new Map(candles.map((c) => [c.timestamp, c])), recentRead: true, startReached: true, ...patch });
const listing = (...histories: PoolHistory[]) => ({ pools: histories.map((h) => h.pool), more: false });
const factsOf = (...histories: PoolHistory[]) => marketFacts(histories, listing(...histories), NOW);

describe('the facts', () => {
  const a = history(1, [candle(ago(400), '2', '50'), candle(ago(300), '90', '9.99'), candle(ago(200), '8', '10'), candle(ago(40), '3', '500'), candle(ago(29), '2', '20'), candle(ago(5), '7', '0'), candle(ago(2), '1', '3')]);
  const b = history(2, [candle(ago(29), '2.5', '80'), candle(ago(1), '0.5', '4')]);

  it('first and last trade, days traded, last $10 day: a day with nothing traded is no trade', () => {
    const facts = factsOf(a, b);
    expect([facts.firstTrade, facts.lastTrade, facts.tradingDays, facts.lastMeaningfulDay]).toEqual([{ day: ago(400), orEarlier: false }, ago(1), 7, ago(29)]);
  });

  it('the last 30 days, today included, over both pools', () => {
    expect([factsOf(a, b).recent.volumeUsd.toString(), factsOf(a, b).recent.days]).toEqual(['107', 3]);
    expect(factsOf(history(1, [candle(ago(30))])).recent.days).toBe(0);
  });

  // A week of $1 days, then one day at $9 among $2 days, then $1.60.
  const week = (end: number, closes: string[], volume = '50') => closes.map((close, i) => candle(ago(end + closes.length - 1 - i), close, volume));
  const spiked = history(1, [...week(60, ['1', '1', '1', '1', '1']), ...week(30, ['2', '2', '9', '2', '2', '2', '2'], '100'), ...week(2, ['1.6'])]);

  it('the peak is the highest seven-day median of $10 days: one day cannot set it', () => {
    const { peak, highestClose } = factsOf(spiked);
    expect([peak!.closeUsd.toString(), peak!.volumeUsd.toString()]).toEqual(['2', '700']);
    expect([highestClose!.closeUsd.toString(), highestClose!.day]).toEqual(['9', ago(34)]);
  });

  it('days under $10 do not count, and a week with fewer than three $10 days names no peak', () => {
    // A hundred dust days at $50 and two real days: nothing to call a peak.
    const dust = Array.from({ length: 100 }, (_, i) => candle(ago(200 - i), '50', '9.99'));
    expect(factsOf(history(1, [...dust, candle(ago(10), '3'), candle(ago(9), '8')])).peak).toBeNull();
    // Three days spread over more than a week are not "a week" either.
    expect(factsOf(history(1, [candle(ago(30)), candle(ago(20)), candle(ago(10))])).peak).toBeNull();
    const three = factsOf(history(1, [...dust, candle(ago(10), '3'), candle(ago(7), '8'), candle(ago(4), '4')])).peak!;
    expect([three.closeUsd.toString(), three.days, three.from, three.to]).toEqual(['4', 3, ago(10), ago(4)]);
    // An even number of days takes the middle of the two middle closes.
    expect(factsOf(history(1, week(5, ['1', '2', '3', '10']))).peak!.closeUsd.toString()).toBe('2.5');
  });

  it('a day\u2019s close is the busiest pool\u2019s', () => {
    const thin = history(2, week(5, ['7', '7', '7'], '11'));
    expect(factsOf(history(1, week(5, ['1', '1', '1'], '1000')), thin).peak!.closeUsd.toString()).toBe('1');
  });

  it('since the peak: the newest $10 day against it, above it too', () => {
    const { sincePeak } = factsOf(spiked);
    expect([sincePeak!.closeUsd.toString(), sincePeak!.day, sincePeak!.belowPercent.toString()]).toEqual(['1.6', ago(2), '20']);
    expect(factsOf(history(1, [...week(9, ['1', '1', '1']), candle(ago(1), '2')])).sincePeak!.belowPercent.toString()).toBe('-100');
    const quiet = factsOf(history(1, [candle(ago(3), '4', '9')]));
    expect([quiet.peak, quiet.sincePeak, quiet.lastMeaningfulDay, quiet.lastTrade]).toEqual([null, null, null, ago(3)]);
  });

  it('"or earlier": history not whole, an older pool not read, or more pools than listed', () => {
    const one = history(1, [candle(ago(50))]);
    const older: PoolRef = { address: pool(9), createdAt: ago(500) };
    const newer: PoolRef = { address: pool(9), createdAt: ago(10) };
    const or = (pools: PoolRef[], more = false, h = one) => marketFacts([h], { pools: [h.pool, ...pools], more }, NOW).firstTrade!.orEarlier;
    expect([or([newer]), or([older]), or([{ address: pool(9), createdAt: null }]), or([], true), or([], false, { ...one, startReached: false })]).toEqual([false, true, true, true, true]);
  });

  it('a pool whose recent page is missing makes the facts partial', () => {
    expect(factsOf(a, history(2, [], { recentRead: false, startReached: false })).partial).toBe(true);
  });
});

// ---- budget, cache and failures --------------------------------------------------------------------------------------

describe('cost and cache', () => {
  const two = { pools: [[pool(1), '2026-01-01T00:00:00Z'], [pool(2), '2026-01-01T00:00:00Z']] as const };
  // Page 0 reaches back 100 days; the older page reaches the creation day.
  const pages = (_pool: string, before: number | undefined) => (before === undefined ? [row(ago(1)), row(ago(100))] : [row(ago(100)), row(seconds('2026-01-01T00:00:00Z'))]);

  it('a record is kept: page 0 for five minutes, older pages for the session', async () => {
    const w = world({ ...two, page: pages });
    expect(read(await w.records.record(MINT, 'full')).calls).toBe(5);
    expect(read(await w.records.record(MINT, 'full')).calls).toBe(0);
    w.pass(300_000);
    const again = read(await w.records.record(MINT, 'full'));
    expect([again.calls, again.facts.firstTrade]).toEqual([3, { day: seconds('2026-01-01T00:00:00Z'), orEarlier: false }]);
    expect(w.asked.slice(5)).toEqual(['list', `${pool(1)} newest`, `${pool(2)} newest`]);
    expect(w.records.spent()).toBe(8);
  });

  it('two requests at once for the same record are one', async () => {
    const w = world({ ...two, page: pages });
    const [x, y] = await Promise.all([w.records.record(MINT, 'full'), w.records.record(MINT, 'full')]);
    expect([x, w.asked.length]).toEqual([y, 5]);
  });

  it('forty requests a session for full records, then "limit"; the gate’s reading is not counted against it', async () => {
    const w = world({ ...two, page: pages });
    const records: MarketRecord[] = [];
    for (let i = 0; i < 9; i += 1) records.push(await w.records.record(addressFrom(200 + i), 'full'));
    expect(records.map((r) => r.calls)).toEqual([5, 5, 5, 5, 5, 5, 5, 5, 0]);
    expect([records[8]!.state, w.records.spent()]).toEqual(['limit', 40]);
    const gate = read(await w.records.record(addressFrom(300), 'recent'));
    expect([gate.calls, gate.pages, gate.limitReached]).toEqual([3, [1, 1], false]);
  });

  it('a record cut by the budget says so, and keeps what is recent of every pool', async () => {
    let endless = false;
    const w = world({ pools: [[pool(1), null], [pool(2), null]], page: (p, before) => (endless ? [row(before ?? ago(1)), row((before ?? ago(1)) - 100 * DAY)] : pages(p, before)) });
    // Records of pools with no creation date: page 0, one older page, and one more that finds nothing older (7 requests each).
    for (let i = 0; i < 5; i += 1) await w.records.record(addressFrom(200 + i), 'full');
    expect(w.records.spent()).toBe(35);
    endless = true;
    const cut = read(await w.records.record(addressFrom(250), 'full'));
    expect([cut.calls, cut.limitReached, cut.facts.partial, cut.facts.firstTrade!.orEarlier]).toEqual([5, true, false, true]);
  });

  it('reads the other pools only when the value shown is more than the two busiest ever traded, and six or fewer are listed', async () => {
    // Every pool: one $100 day, reaching its creation. So the two busiest traded $200 in all.
    const created = '2026-11-01T00:00:00Z';
    const list = (n: number) => Array.from({ length: n }, (_, i) => [pool(i), created] as const);
    const day = () => [row(seconds(created), 1, 100)];
    const read = async (pools: number, shown: string | null) => {
      const w = world({ pools: list(pools), page: day });
      const r = await w.records.record(MINT, 'full', { shownUsd: shown === null ? null : parseDecimal(shown) });
      if (r.state !== 'read') throw new Error(r.state);
      return [r.calls, r.pools.checked];
    };
    expect(await read(5, '201')).toEqual([6, 5]);
    expect(await read(5, '200')).toEqual([3, 2]);
    expect(await read(5, null)).toEqual([3, 2]);
    expect(await read(7, '1000000')).toEqual([3, 2]);
    // Two long histories leave no page for a third pool: nothing is spent on it.
    const endless = (_p: string, before: number | undefined) => [row(before ?? ago(1)), row((before ?? ago(1)) - 100 * DAY)];
    const w = world({ pools: [[pool(0), null], [pool(1), null], [pool(2), null]], page: endless });
    const long = await w.records.record(MINT, 'full', { shownUsd: parseDecimal('1000000') });
    expect([long.calls, long.state === 'read' && long.pools.checked]).toEqual([13, 2]);
  });

  it('no pool, an unreadable list, too many pools and a failed page are each their own answer', async () => {
    const none = world({});
    expect((await none.records.record(MINT, 'full')).state).toBe('no-pool');
    expect((await none.records.record(MINT, 'recent')).calls).toBe(0);
    expect((await world({ pools: [] }).records.record(MINT, 'full')).state).toBe('no-pool');
    expect((await world({ pools: [['not an address', null]] }).records.record(MINT, 'full')).state).toBe('unreadable');
    const seven = world({ pools: Array.from({ length: 7 }, (_, i) => [pool(i), null] as const) });
    expect(await seven.records.record(MINT, 'recent')).toMatchObject({ state: 'too-many-pools', listed: 7, calls: 1 });
    const broken = world({ ...two, page: (p, before) => (p === pool(2) ? { status: 400 } : pages(p, before)) });
    const partial = read(await broken.records.record(MINT, 'full'));
    expect([partial.facts.partial, partial.facts.firstTrade!.orEarlier, partial.pages]).toEqual([true, true, [2, 0]]);
  });

  it('the route lets a page of days gone by be cached for a week, and the newest for five minutes', async () => {
    const w = world({ page: () => [row(ago(1))] });
    const header = async (before?: number) => (await w.api.routes.poolOhlcv(new Request(`https://app.test/api/cg/pool-ohlcv?pool=${pool(1)}&mint=${MINT}${before === undefined ? '' : `&before=${before}`}`))).headers.get('cache-control');
    // The test world's clock is its own: a day long gone by is old to any of them.
    expect(await header()).toBe('public, s-maxage=300, stale-while-revalidate=600');
    expect(await header(1_600_000_000)).toBe('public, s-maxage=604800, stale-while-revalidate=1209600');
    expect(await header(4_000_000_000)).toBe('public, s-maxage=300, stale-while-revalidate=600');
  });
});

describe('the days a record\'s chart draws', () => {
  it('takes each day from the pool that traded most that day, skips days under $10, and asks for nothing', async () => {
    const pages: Record<string, Row[]> = { [pool(1)]: [row(ago(3), 1, 100), row(ago(2), 2, 500), row(ago(1), 3, 9)], [pool(2)]: [row(ago(3), 4, 200), row(ago(2), 5, 50)] };
    const w = world({ pools: [[pool(1), null], [pool(2), null]], page: (address, before) => (before === undefined ? pages[address]! : []) });
    await w.records.record(MINT, 'full');
    const asked = w.asked.length;
    expect(w.records.series(MINT).map((c) => [c.timestamp, c.close.toString()])).toEqual([[ago(3), '4'], [ago(2), '2']]);
    expect(w.records.series(addressFrom(2))).toEqual([]);
    expect(w.asked).toHaveLength(asked);
  });
});
