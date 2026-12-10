// R2.1: CoinGecko enrichment. The real route and CoinGecko client over a scripted network. The acceptance case replays the
// answers recorded by test/live/r21.live.test.ts (r21-* fixtures) for the recorded wallets.
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { createEnrichment } from '@client/enrichment';
import { PRICING, REFERENCE_PRICE_IDS } from '@core/constants';
import type { TokenAccount } from '@core/domain';
import { holdingsOf, priceStatus, valueHolding, type MarketReading, type ValuedHolding } from '@core/market';
import { fromBaseUnits, mul, parseDecimal, sum, U64_MAX } from '@core/money';

import { makeApi } from './support/api';
import { loadFixture } from './support/fixtures';
import { readRecorded } from './support/reader';
import { addressFrom } from './support/token-bytes';
import { fixtureStep, type Step } from './support/upstream';

const NOW = 1_800_000_000_000;
const DAY = 86_400;

/** The enrichment as the browser has it, over our route and client; `answer` is what CoinGecko says to each request. */
function wired(answer: (url: URL, index: number) => Step | undefined, options: { now?: () => number; forceUnavailable?: boolean } = {}) {
  const asked: URL[] = [];
  // Pricing a wallet also starts the load of CoinGecko's list of coins (candidate 2): that request is not one of the pricing batches.
  const api = makeApi({ coingecko: (_body, call) => (call.url.includes('/coins/list') ? { status: 500, body: {} } : (asked.push(new URL(call.url)), answer(new URL(call.url), asked.length - 1) ?? { status: 500, body: {} })) }, options.forceUnavailable ? { forceUnavailable: true } : {});
  let now = NOW;
  const clock = { now: options.now ?? (() => now) };
  const enrichment = createEnrichment({
    fetch: (input, init) => (String(input).endsWith('/api/cg/sol-price') ? api.routes.solPrice(new Request(`https://app.test${String(input)}`, init)) : api.routes.tokens(new Request(`https://app.test${String(input)}`, { ...init, headers: { 'content-type': 'application/json' } }))),
    clock,
    sleep: async () => {},
    random: () => 0.5,
  });
  return { enrichment, asked, pass: (ms: number) => void (now += ms) };
}

const mintsIn = (url: URL) => (url.pathname.split('/tokens/multi/')[1] ?? '').split(',');
const flagged = (url: URL) => url.searchParams.get('include_inactive_source') === 'true';

interface Row {
  price?: string | null;
  /** Days since the last trade; only in the flagged answer. */
  age?: number;
  decimals?: number;
  broken?: boolean;
}
/** A `tokens/multi` answer in the recorded shape, for the mints asked that have a row. */
const multi = (url: URL, rows: Record<string, Row>): Step => ({
  status: 200,
  body: {
    data: mintsIn(url)
      .filter((m) => rows[m])
      .map((m) => {
        const r = rows[m] as Row;
        return { id: `solana_${m}`, attributes: { address: m, name: 'T', symbol: 'T', decimals: r.broken ? 'six' : (r.decimals ?? 6), price_usd: r.price === undefined ? '1' : r.price, total_reserve_in_usd: '10', ...(flagged(url) ? { last_trade_timestamp: String(NOW / 1000 - Math.round((r.age ?? 0) * DAY)) } : {}) } };
      }),
    included: [],
  },
});

const account = (mint: string, amount: bigint, decimals: number | null, shown?: { value: string; basis: 'raw' | 'scaled-ui-amount' }): TokenAccount =>
  ({ mint, amount, decimals, display: decimals === null ? null : { basis: shown?.basis ?? 'raw', value: shown ? parseDecimal(shown.value) : fromBaseUnits(amount, decimals), derived: false, at: NOW } }) as unknown as TokenAccount;
const valueOf = (a: TokenAccount, reading: MarketReading): ValuedHolding => valueHolding(holdingsOf([a])[0]!, reading);
const MINT = addressFrom(1);

describe('the recorded wallets enrich exactly as CoinGecko answered', () => {
  const dir = join(__dirname, 'fixtures', 'coingecko');
  const recorded = (wallet: string) => readdirSync(dir).filter((f) => f.startsWith(`r21-${wallet}-`)).map((f) => loadFixture('coingecko', f.replace(/\.json$/, '')));
  // These answers were recorded before the app asked for each pool's two sides (R3.3), so that parameter is not matched.
  const keyOf = (path: string, query: Record<string, string>) => `${path}?${new URLSearchParams(Object.entries(query).filter(([name]) => name !== 'include_composition').sort())}`;

  /** As the live run did it: the three wallets one after another through one enrichment, at the time of the recording. */
  async function replay() {
    const fixtures = ['tidy', 't22', 'many'].flatMap(recorded);
    const answers = new Map(fixtures.map((f) => [keyOf(f.provenance.path, f.provenance.query as Record<string, string>), { status: f.response.status, headers: {}, bodyText: f.response.bodyText ?? JSON.stringify(f.response.body) }]));
    const at = Date.parse(fixtures[0]!.provenance.capturedAt);
    // The SOL price request comes with the first wallet that holds SOL, USDC or USDT (their reference prices, SPEC 4.2).
    const w = wired((url) => (url.pathname.endsWith('/simple/price') ? fixtureStep('coingecko', 'simple-price-reference') : answers.get(keyOf(url.pathname, Object.fromEntries(url.searchParams)))), { now: () => at });
    // The tidy wallet had changed since its recording: its mints are the ones CoinGecko was asked for.
    await w.enrichment.read(recorded('tidy')[0]!.provenance.path.split('/multi/')[1]!.split(','));
    const wallet = async (id: 'many' | 't22') => {
      const before = w.asked.length;
      const held = holdingsOf((await readRecorded(id)).reading.accounts);
      const { readings, unavailable } = await w.enrichment.read(held.map((h) => h.mint));
      return { valued: held.map((h) => valueHolding(h, readings.get(h.mint)!)), asked: w.asked.slice(before).filter((u) => u.pathname.includes('/tokens/multi/')), unavailable };
    };
    return { fixtures, t22: await wallet('t22'), many: await wallet('many') };
  }
  const price = (h: ValuedHolding) => (h.reading.marketData === 'read' ? h.reading.price : null);
  const total = (values: readonly (ValuedHolding['listedValueUsd'])[]) => sum(values.flatMap((v) => (v ? [v] : []))).toFixed(2);

  it('the spam-heavy wallet: 174 holdings (three already priced) in four batches and one default re-check, every price as answered', async () => {
    const { fixtures, many } = await replay();
    const { asked, valued, unavailable } = many;
    expect(unavailable).toBe(false);
    expect(asked.map((u) => [mintsIn(u).length, flagged(u)])).toEqual([[50, true], [50, true], [50, true], [21, true], [33, false]]);
    const rows = new Map<string, Record<string, string | null>>();
    for (const f of fixtures) for (const d of (JSON.parse(f.response.bodyText ?? JSON.stringify(f.response.body)) as { data: { attributes: Record<string, string | null> }[] }).data) rows.set(`${d.attributes['address']}:${(f.provenance.query as Record<string, string>)['include_inactive_source'] ?? 'default'}`, d.attributes);
    for (const h of valued) {
      const p = price(h);
      if (!p) continue;
      // SOL, wrapped SOL, USDC and USDT are listed at CoinGecko's reference price, not the pool's answer.
      if (p.source === 'reference') {
        expect(p.usd.toFixed(), h.mint).toBe(String((loadFixture('coingecko', 'simple-price-reference').response.body as Record<string, { usd: number }>)[REFERENCE_PRICE_IDS[h.mint as keyof typeof REFERENCE_PRICE_IDS]]!.usd));
        continue;
      }
      const source = p.status === 'current' && p.lastTradeAt === null ? 'default' : 'true';
      expect(p.usd.toFixed(), h.mint).toBe(parseDecimal(rows.get(`${h.mint}:${source}`)!['price_usd']!).toFixed());
      const value = mul(fromBaseUnits(h.raw, h.decimals!), p.usd).toFixed();
      expect((h.listedValueUsd ?? h.oldValueUsd)?.toFixed()).toBe(value);
    }
    const count = (t: (h: ValuedHolding) => boolean) => valued.filter(t).length;
    expect([count((h) => price(h)?.status === 'current'), count((h) => price(h)?.status === 'old'), count((h) => h.marketData === 'read' && price(h) === null), count((h) => h.marketData === 'unlisted'), count((h) => h.marketData === 'unreadable')]).toEqual([73, 30, 1, 70, 0]);
    expect([total(valued.map((h) => h.listedValueUsd)), total(valued.map((h) => h.oldValueUsd))]).toEqual(['6087.55', '21267.76']);
  });

  it('the Token-2022 wallet: the price an idle pool would replace is taken back from the default answer', async () => {
    const { t22: { valued } } = await replay();
    const hoshi = valued.find((h) => h.mint.startsWith('763wwGJN'))!;
    expect(price(hoshi)).toMatchObject({ status: 'current', lastTradeAt: null });
    expect(price(hoshi)?.usd.toFixed()).toBe('0.000002845533114');
  });
});

describe('what a holding is listed at', () => {
  const read = (usd: string, status: 'current' | 'old' = 'current', decimals = 6): MarketReading => ({ marketData: 'read', fetchedAt: NOW, price: { usd: parseDecimal(usd), status, lastTradeAt: null }, token: { decimals } as never });

  it('uses the raw amount for a scaled token, whatever the wallet shows (NFLXx: shown ten times the raw)', () => {
    const h = valueOf(account(MINT, 100_000_000n, 8, { value: '10', basis: 'scaled-ui-amount' }), read('582.0811998407', 'current', 8));
    expect([h.listedValueUsd?.toFixed(), h.shown?.value.toFixed(), h.shown?.basis]).toEqual(['582.0811998407', '10', 'scaled-ui-amount']);
  });

  it('is exact for a collectible count and for the largest balance a token account can hold', () => {
    expect(valueOf(account(MINT, 7n, 0), read('0.1', 'current', 0)).listedValueUsd?.toFixed()).toBe('0.7');
    expect(valueOf(account(MINT, U64_MAX, 9), read('0.000000000000000001', 'current', 9)).listedValueUsd?.toFixed()).toBe('0.000000018446744073709551615');
    expect(valueOf(account(MINT, U64_MAX, 0), read('1234.5', 'current', 0)).listedValueUsd?.toFixed()).toBe('22772505558994441468717.5'); // no float could hold it
  });

  it('sums the accounts of a mint, keeps an old price out of what is listed, and flags other decimals', () => {
    const [h] = holdingsOf([account(MINT, 1_000_000n, 6), account(MINT, 2_500_000n, 6), account(addressFrom(2), 0n, 6)]);
    const old = valueHolding(h!, read('2', 'old', 9));
    expect([h?.raw, old.listedValueUsd, old.oldValueUsd?.toFixed(), old.decimalsMismatch]).toEqual([3_500_000n, null, '7', true]);
    expect(valueOf(account(MINT, 5n, null), read('2')).listedValueUsd).toBeNull(); // no decimals, no value
  });
});

describe('current or old', () => {
  it('is current up to seven days after the last trade, and never without a stamp', () => {
    const at = (age: number) => priceStatus(NOW / 1000 - age, NOW);
    expect([at(0), at(PRICING.oldAfterSeconds), at(PRICING.oldAfterSeconds + 1), priceStatus(null, NOW)]).toEqual(['current', 'current', 'old', 'old']);
  });

  it('asks again by default only for old ones: a default price is listed, none leaves it old with its date', async () => {
    const [a, b, c] = [addressFrom(1), addressFrom(2), addressFrom(3)];
    const w = wired((url) => multi(url, flagged(url) ? { [a]: { age: 1 }, [b]: { age: 30, price: '5' }, [c]: { age: 30, price: '7' } } : { [b]: { price: '6' }, [c]: { price: null } }));
    const { readings } = await w.enrichment.read([a, b, c]);
    expect(w.asked.map((u) => [mintsIn(u), flagged(u)])).toEqual([[[a, b, c], true], [[b, c], false]]);
    const price = (m: string) => (readings.get(m) as { price: { usd: { toFixed(): string }; status: string; lastTradeAt: number | null } }).price;
    expect([price(a).status, price(b).status, price(b).usd.toFixed(), price(b).lastTradeAt, price(c).status, price(c).usd.toFixed(), price(c).lastTradeAt]).toEqual(['current', 'current', '6', null, 'old', '7', NOW / 1000 - 30 * DAY]);
  });
});

describe('batches, gaps and the cache', () => {
  const mints = Array.from({ length: 230 }, (_, i) => addressFrom(100 + i));
  const everything = (url: URL) => multi(url, Object.fromEntries(mintsIn(url).map((m) => [m, {}])));

  it('sends 50 a call, at most four at once, and reports as each answers', async () => {
    let open = 0;
    let most = 0;
    const seen: number[] = [];
    const e = createEnrichment({
      fetch: async (_url, init) => {
        most = Math.max(most, (open += 1));
        await new Promise((r) => setTimeout(r, 5));
        open -= 1;
        const asked = (JSON.parse(String(init?.body)) as { mints: string[] }).mints;
        seen.push(asked.length);
        return new Response(JSON.stringify({ result: { read: [], unreadable: [], unlisted: asked } }));
      },
      clock: { now: () => NOW },
      sleep: async () => {},
      random: () => 0.5,
    });
    let reports = 0;
    const { readings } = await e.read([...mints, mints[0]!], () => (reports += 1));
    expect([seen.sort(), most, reports, readings.size]).toEqual([[30, 50, 50, 50, 50], 4, 5, 230]);
  });

  it('tells apart no row, a broken row and no answer', async () => {
    const [gone, broken, ok] = [addressFrom(1), addressFrom(2), addressFrom(3)];
    const w = wired((url) => (mintsIn(url).includes(ok) ? multi(url, { [broken]: { broken: true }, [ok]: {} }) : { status: 400, body: {} }));
    const second = mints.slice(0, 50);
    const { readings, unavailable } = await w.enrichment.read([gone, broken, ok, ...mints.slice(50, 97), ...second]);
    expect([readings.get(gone)?.marketData, readings.get(broken)?.marketData, readings.get(ok)?.marketData, readings.get(second[0]!)?.marketData, unavailable]).toEqual(['unlisted', 'unreadable', 'read', 'unchecked', false]);
    expect(valueOf(account(broken, 1n, 6), readings.get(broken)!).listedValueUsd).toBeNull();
  });

  it('reuses a reading for 30 seconds, then asks again; a failed refresh keeps the old one with its own time', async () => {
    let down = false;
    const w = wired((url) => (down ? { status: 500, body: {} } : everything(url)));
    const first = (await w.enrichment.read([MINT])).readings.get(MINT);
    w.pass(PRICING.tokenTtlMs - 1);
    await w.enrichment.read([MINT]);
    expect(w.asked).toHaveLength(1);
    w.pass(1);
    down = true;
    const stale = (await w.enrichment.read([MINT])).readings.get(MINT);
    expect(w.asked.length).toBeGreaterThan(1);
    expect(stale).toEqual(first);
    expect((stale as { fetchedAt: number }).fetchedAt).toBe(NOW);
  });

  it('with CoinGecko unavailable, says so, checks nothing and stops asking', async () => {
    const w = wired(everything, { forceUnavailable: true });
    const { readings, unavailable } = await w.enrichment.read(mints);
    expect([unavailable, [...new Set([...readings.values()].map((r) => r.marketData))], w.asked.length]).toEqual([true, ['unchecked'], 0]);
  });

  it('keeps the SOL price a minute, with its time, and through a failure', async () => {
    let down = false;
    const w = wired(() => (down ? { status: 500, body: {} } : { status: 200, body: { solana: { usd: 62.26 } } }));
    expect((await w.enrichment.solPrice())?.usd.toFixed()).toBe('62.26');
    await w.enrichment.solPrice();
    expect(w.asked).toHaveLength(1);
    w.pass(PRICING.solTtlMs);
    down = true;
    expect(await w.enrichment.solPrice()).toMatchObject({ fetchedAt: NOW });
  });
});
