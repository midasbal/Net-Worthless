// R3.2: market analytics. The research sample E1 (37 tokens, labelled by hand from the research table), then one rule per case, and
// the reserve rule on the recorded answer that needed it.
import { describe, expect, it } from 'vitest';

import { analyseRecord, type MarketClass, type RecordReading } from '@core/market-analysis';
import { marketFacts, type DayCandle, type MarketFacts, type PoolHistory, type PoolRef } from '@core/market-record';
import { reserveOf, valueHolding, holdingsOf, type MarketReading } from '@core/market';
import { fromJsonDouble, parseDecimal } from '@core/money';
import { planQuotes } from '@core/sellable';

import { loadFixture } from './support/fixtures';
import { pricedWallets } from './support/recorded-wallets';

const DAY = 86_400;
const d = parseDecimal;

// ---- the research sample ------------------------------------------------------------------------------------------

interface Sample {
  mint: string;
  name: string;
  research: 'still-trading' | 'obituary' | 'false-death' | 'no-market';
  expected: MarketClass;
  balance: string | null;
  stamp: number | null;
  pools: [string, string | null][];
  candles: Record<string, [number, number, number][]>;
}
const e1 = loadFixture('coingecko', 'e1-markets');
const SAMPLE = (e1.response.body as { tokens: Sample[] }).tokens;
const AT = Date.parse(e1.provenance.capturedAt);

function analysed(t: Sample) {
  let record: RecordReading = { state: 'no-pool' };
  if (t.pools.length > 0) {
    const pools: PoolRef[] = t.pools.map(([address, created]) => ({ address, createdAt: created === null ? null : Math.floor(Date.parse(created) / 1000) }));
    const histories: PoolHistory[] = Object.entries(t.candles).map(([address, rows]) => ({
      pool: pools.find((p) => p.address === address)!,
      candles: new Map(rows.map(([timestamp, close, volume]) => [timestamp, { timestamp, close: fromJsonDouble(close).value, volumeUsd: fromJsonDouble(volume).value }])),
      recentRead: true,
      startReached: false,
    }));
    const listing = { pools, more: pools.length >= 20 };
    record = { state: 'read', facts: marketFacts(histories, listing, AT), pools: { listed: pools.length, more: listing.more, checked: histories.length } };
  }
  return { record, analysis: analyseRecord(record, { stamp: t.stamp, balance: t.balance === null ? null : d(t.balance), nowMs: AT }) };
}

describe('the research sample (E1)', () => {
  it.each(SAMPLE.map((t) => [t.name, t] as const))('%s', (_, token) => {
    expect(analysed(token).analysis.class).toBe(token.expected);
  });

  it('reproduces the research classes: 7 obituaries, 9 still trading, 1 false death, 20 with no market', () => {
    const of: Record<MarketClass, Sample['research'] | null> = { dormant: 'obituary', trading: 'still-trading', fading: 'still-trading', elsewhere: 'false-death', 'no-pool': 'no-market', unknown: null };
    const counts: Record<string, number> = {};
    for (const t of SAMPLE) {
      const cls = of[analysed(t).analysis.class]!;
      expect(cls, t.name).toBe(t.research);
      counts[cls] = (counts[cls] ?? 0) + 1;
    }
    expect(counts).toEqual({ obituary: 7, 'still-trading': 9, 'false-death': 1, 'no-market': 20 });
  });

  it('the false death is told as trading elsewhere, never as a quiet market', () => {
    const { analysis } = analysed(SAMPLE.find((t) => t.name === 'SOBB')!);
    expect([analysis.order[0], analysis.quietSince, analysis.stampConflict, analysis.coverage]).toEqual(['elsewhere', null, true, { checked: 2, listed: 11, more: false, complete: false }]);
  });

  it('the dead ones lead with the date they went quiet', () => {
    const quiet = analysed(SAMPLE.find((t) => t.name === 'sSTREAM')!).analysis;
    expect([quiet.order[0], new Date(quiet.quietSince! * 1000).toISOString().slice(0, 10)]).toEqual(['quiet-since', '2025-02-21']);
    // A little still trades: the lead is the last $10 day, and nothing says "no trades".
    const dust = analysed(SAMPLE.find((t) => t.name === 'xWHALES')!).analysis;
    expect([dust.order[0], dust.quietSince]).toEqual(['last-meaningful', null]);
  });
});

// ---- one rule per case ---------------------------------------------------------------------------------------------

const NOW = Date.parse('2026-12-07T12:00:00Z');
const TODAY = Date.parse('2026-12-07T00:00:00Z') / 1000;
const ago = (days: number) => TODAY - days * DAY;
const candle = (timestamp: number, volume = '100', close = '2'): DayCandle => ({ timestamp, close: d(close), volumeUsd: d(volume) });

interface Case {
  candles: DayCandle[];
  stamp?: number | null;
  listed?: number;
  partial?: boolean;
  balance?: string | null;
}
function run(c: Case) {
  const pool: PoolRef = { address: 'p', createdAt: null };
  const facts: MarketFacts = marketFacts([{ pool, candles: new Map(c.candles.map((x) => [x.timestamp, x])), recentRead: !c.partial, startReached: true }], { pools: [pool], more: false }, NOW);
  return analyseRecord({ state: 'read', facts, pools: { listed: c.listed ?? 1, more: false, checked: 1 } }, { stamp: c.stamp ?? null, balance: c.balance ? d(c.balance) : null, nowMs: NOW });
}

describe('classes', () => {
  it('trading within 30 days of a $10 day, fading within 90, dormant after, or with no $10 day at all', () => {
    const cls = (day: number, volume = '10') => run({ candles: [candle(ago(day), volume)] }).class;
    expect([cls(0), cls(29), cls(30), cls(89), cls(90), cls(1, '9.99')]).toEqual(['trading', 'trading', 'fading', 'fading', 'dormant', 'dormant']);
  });

  it('the stamp contradicts the candles only two days past the newest trade of any size, and moves the class only with pools unread', () => {
    const quiet = [candle(ago(200)), candle(ago(100), '1')];
    const of = (days: number, listed: number) => {
      const a = run({ candles: quiet, stamp: ago(days) + 3_600, listed });
      return [a.class, a.stampConflict];
    };
    expect([of(100, 3), of(99, 3), of(98, 3), of(98, 1)]).toEqual([['dormant', false], ['dormant', false], ['elsewhere', true], ['dormant', true]]);
  });

  it('with a recent page missing, what was seen stands and what was not seen is not concluded', () => {
    const seen = run({ candles: [candle(ago(3))], partial: true });
    const unseen = run({ candles: [candle(ago(200))], partial: true });
    expect([seen.class, unseen.class, unseen.quietSince, unseen.order[0], seen.order.includes('since-peak')]).toEqual(['trading', 'unknown', null, 'incomplete', false]);
  });

  it('no pool, or a record that was not read', () => {
    const none = (state: 'no-pool' | 'unreadable' | 'limit') => analyseRecord({ state }, { stamp: null, balance: null, nowMs: NOW });
    expect([none('no-pool').order, none('unreadable').class, none('limit').order]).toEqual([['no-pool'], 'unknown', ['incomplete']]);
  });
});

describe('the order the facts are told in', () => {
  const week = (end: number) => [candle(ago(end + 2)), candle(ago(end + 1)), candle(ago(end))];

  it('no trade in 30 days: the date first, before any price', () => {
    expect(run({ candles: week(40) }).order).toEqual(['quiet-since', 'last-meaningful', 'peak', 'since-peak', 'first-trade', 'coverage']);
    expect(run({ candles: week(30) }).order[0]).toBe('quiet-since');
    expect(run({ candles: week(29) }).order).toEqual(['still-trading', 'peak', 'since-peak', 'first-trade', 'coverage']);
  });

  it('only what there is', () => {
    expect(run({ candles: [candle(ago(400), '1')] }).order).toEqual(['quiet-since', 'first-trade', 'coverage']);
  });
});

describe('what the holding would have been at the peak', () => {
  const candles = [candle(ago(13), '3'), candle(ago(12), '100'), candle(ago(11), '200'), candle(ago(10), '50')];

  it('against everything traded in the seven days ending on the last day counted, days under $10 included', () => {
    expect(run({ candles, balance: '176' }).atPeak).toMatchObject({ exceedsVolume: false });
    const more = run({ candles, balance: '176.6' }).atPeak!;
    expect([more.usd.toString(), more.weekVolumeUsd.toString(), more.exceedsVolume]).toEqual(['353.2', '353', true]);
  });

  it('nothing without a balance or without a peak', () => {
    expect(run({ candles }).atPeak).toBeNull();
    expect(run({ candles: [candle(ago(3))], balance: '5' }).atPeak).toBeNull();
  });
});

// ---- two figures that cannot both be true ------------------------------------------------------------------------

describe('the reserve rule', () => {
  const token = (total: string | null, ...pools: string[]) => ({ totalReserveUsd: total === null ? null : d(total), topPools: pools.map((p) => ({ address: 'p', name: 'n' as never, createdAt: null, reserveUsd: d(p), volume24hUsd: null })) });
  const of = (total: string | null, ...pools: string[]) => {
    const r = reserveOf(token(total, ...pools));
    return [r.usd?.toString() ?? null, r.otherUsd?.toString() ?? null];
  };

  it('a pool more than ten times its token’s total contradicts it; the total is used and the other said', () => {
    expect([of('2', '4866717783'), of('2', '20'), of('2', '20.01'), of('1000', '5'), of('0', '0.5'), of(null, '50'), of('2')]).toEqual([
      ['2', '4866717783'],
      ['2', null],
      ['2', '20.01'],
      // A total far above one pool is normal: the answer carries only one of its pools.
      ['1000', null],
      ['0', null],
      [null, null],
      ['2', null],
    ]);
  });

  it('a total of zero beside a contradicting pool is not "no reserve": Jupiter is asked', () => {
    const account = (mint: string) => ({ mint, amount: 1_000_000n, decimals: 6, frozen: false, isNative: false, display: null, condition: { kind: 'holding' }, flags: [], accountExtensions: [], mintExtensions: [] }) as never;
    const reading = (t: ReturnType<typeof token>): MarketReading => ({ marketData: 'read', fetchedAt: NOW, price: { usd: d('9'), status: 'current', lastTradeAt: null }, token: { ...t, decimals: 6 } as never });
    const holdings = [valueHolding(holdingsOf([account('a')])[0]!, reading(token('0', '500'))), valueHolding(holdingsOf([account('b')])[0]!, reading(token('0')))];
    const plan = planQuotes(holdings);
    expect([plan.jobs.map((j) => j.mint), [...plan.skipped.keys()]]).toEqual([['a'], ['b']]);
  });

  it('on the recorded look-alike ORCA: $2 of reserve, with the $4.87 billion said beside it', async () => {
    const { wallets } = await pricedWallets();
    const fake = wallets.many.valued.find((h) => h.mint.startsWith('BBHxdV'))!;
    const read = fake.reading as Extract<MarketReading, { marketData: 'read' }>;
    expect([reserveOf(read.token).usd!.toString(), reserveOf(read.token).otherUsd!.toString()]).toEqual(['2.0012084554690217704', '4866717783.3752']);
  });
});
