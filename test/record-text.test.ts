// R3.3: the market record as sentences. Every class and fact against the exact words, the "ever traded" line on the recorded
// look-alike ORCA, and the word guard over the templates.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { FORBIDDEN_PARTNERSHIP_PHRASES, FORBIDDEN_WORDS } from '@core/constants';
import { RECORD } from '@core/copy/record';
import { analyseRecord, type RecordFact, type RecordReading } from '@core/market-analysis';
import { marketFacts, pagingStep, type DayCandle, type PoolHistory, type PoolRef } from '@core/market-record';
import { fromBaseUnits, fromJsonDouble, parseDecimal } from '@core/money';
import { renderRecord, type RecordTextInput } from '@core/record-text';

import * as copy from '../scripts/check/copy.mjs';
import { loadFixture } from './support/fixtures';
import { pricedWallets } from './support/recorded-wallets';
import { makeTree, removeTrees } from './support/tree';

const DAY = 86_400;
const d = parseDecimal;
const NOW = Date.parse('2026-12-07T12:00:00Z');
const TODAY = Date.parse('2026-12-07T00:00:00Z') / 1000;
const ago = (days: number) => TODAY - days * DAY;
const candle = (timestamp: number, volume = '100', close = '2'): DayCandle => ({ timestamp, close: d(close), volumeUsd: d(volume) });

interface Case {
  candles?: DayCandle[];
  listed?: number;
  more?: boolean;
  recentRead?: boolean;
  startReached?: boolean;
  state?: 'no-pool' | 'unreadable' | 'unavailable' | 'limit' | 'too-many-pools';
  stamp?: number | null;
  balance?: string;
  shown?: [string, 'current' | 'old'];
  refusal?: RecordTextInput['refusal'];
}

function lines(c: Case): Partial<Record<RecordFact, string>> & { order: string[] } {
  const pools: PoolRef[] = Array.from({ length: c.listed ?? 1 }, (_, i) => ({ address: `p${i}`, createdAt: null }));
  let record: RecordReading = { state: c.state ?? 'no-pool' };
  if (!c.state) {
    const history: PoolHistory = { pool: pools[0]!, candles: new Map((c.candles ?? []).map((x) => [x.timestamp, x])), recentRead: c.recentRead ?? true, startReached: c.startReached ?? true };
    const listing = { pools, more: c.more ?? false };
    record = { state: 'read', facts: marketFacts([history], listing, NOW), pools: { listed: pools.length, more: listing.more, checked: 1 } };
  }
  const stamp = c.stamp ?? null;
  const balance = c.balance ? d(c.balance) : null;
  const analysis = analyseRecord(record, { stamp, balance, shown: c.shown ? { usd: d(c.shown[0]), basis: c.shown[1] } : null, refused: c.refusal != null, nowMs: NOW });
  const rendered = renderRecord({ record, analysis, balance, stamp, refusal: c.refusal ?? null, asOfMs: NOW });
  return { ...Object.fromEntries(rendered.map((l) => [l.fact, l.text])), order: rendered.map((l) => l.fact) };
}

const week = (end: number, closes: string[], volume = '100') => closes.map((close, i) => candle(ago(end + closes.length - 1 - i), volume, close));

describe('each class says its sentences', () => {
  it('still trading', () => {
    const r = lines({ candles: [...week(40, ['4', '4', '4']), ...week(0, ['1', '1', '1'])], stamp: ago(0) + 60 });
    expect(r.order).toEqual(['still-trading', 'peak', 'since-peak', 'first-trade', 'coverage']);
    expect(r['still-trading']).toBe('Still trading: CoinGecko shows $300.00 traded on 3 days in the 30 days to 2026-12-07 in its one pool.');
    expect(r.peak).toBe("Peak: $4.00, the highest 7-day median of CoinGecko's daily closes, counting days with at least $10 traded (3 or more), week to 2026-10-28.");
    expect(r['since-peak']).toBe("On 2026-12-07, the newest day with at least $10 traded, CoinGecko's close was $1.00: 75.0% under the peak.");
    expect(r['first-trade']).toBe("CoinGecko's first candle in its one pool is 2026-10-26; trades on 6 days since.");
    expect(r.coverage).toBe('CoinGecko lists 1 pool; 1 checked, as of 2026-12-07.');
  });

  it('quiet: the date first; then the last $10 day with CoinGecko’s own time', () => {
    const r = lines({ candles: [candle(ago(100)), candle(ago(60), '3')], stamp: ago(60) + 3_600 });
    expect(r.order).toEqual(['quiet-since', 'last-meaningful', 'first-trade', 'coverage']);
    expect(r['quiet-since']).toBe("No trades since 2026-10-08 in CoinGecko's daily candles for its one pool.");
    expect(r['last-meaningful']).toBe("The last day with at least $10 traded was 2026-08-29 (CoinGecko daily candles, its one pool). CoinGecko's own last-trade time: 2026-10-08.");
    expect(lines({ candles: [candle(ago(2), '3')] })['last-meaningful']).toBe("No day with at least $10 traded in CoinGecko's daily candles for its one pool, as of 2026-12-07.");
  });

  it('trading elsewhere', () => {
    const r = lines({ candles: [candle(ago(800))], listed: 11, stamp: ago(6) });
    expect(r.order[0]).toBe('elsewhere');
    expect(r.elsewhere).toBe("CoinGecko's last trade for this token, 2026-12-01, is later than any in the pools checked, whose candles end 2024-09-28.");
    expect(r.coverage).toBe('CoinGecko lists 11 pools; 1 checked, as of 2026-12-07.');
    expect(lines({ candles: [candle(ago(1))], listed: 20, more: true }).coverage).toBe('CoinGecko lists 20 or more pools; 1 checked, as of 2026-12-07.');
    expect(lines({ candles: [candle(ago(1))], listed: 4 })['still-trading']).toContain('in the 1 pool checked of 4.');
  });

  it('no pool, and every way of not being read', () => {
    expect(lines({ state: 'no-pool' })['no-pool']).toBe("CoinGecko tracks no trading pool for this token (checked 2026-12-07). It may never have had a market, or it traded only where CoinGecko doesn't look.");
    expect([lines({ state: 'unreadable' }).incomplete, lines({ state: 'unavailable' }).incomplete, lines({ state: 'limit' }).incomplete, lines({ state: 'too-many-pools' }).incomplete, lines({ candles: [candle(ago(200))], recentRead: false }).incomplete]).toEqual([
      "CoinGecko's list of pools for this token could not be read on 2026-12-07.",
      'CoinGecko could not be reached on 2026-12-07.',
      'No market record was read on 2026-12-07: the limit for this visit is reached.',
      'CoinGecko lists more pools for this token than the burn check reads, as of 2026-12-07.',
      "Part of CoinGecko's history could not be read on 2026-12-07. Only what was seen is said here.",
    ]);
  });

  it('Jupiter is mentioned only when it refused, and as it refused', () => {
    const candles = week(0, ['1', '1', '1']);
    expect(lines({ candles }).order).not.toContain('jupiter');
    const at = Date.parse('2026-12-07T09:00:00Z');
    const refused = lines({ candles, refusal: { kind: 'no-quote', at } });
    expect([refused.order[1], refused.jupiter]).toEqual(['jupiter', 'Jupiter had no quote for your amount on 2026-12-07.']);
    expect(lines({ state: 'no-pool', refusal: { kind: 'not-at-once', at } }).jupiter).toBe('Jupiter would not take your whole amount at once on 2026-12-07.');
  });

  it('a small price keeps its figures; the balance at the peak is rounded down and set against the week', () => {
    const r = lines({ candles: week(3, ['0.00003007', '0.00003007', '0.00003007'], '20'), balance: '4088624.9094' });
    expect(r.peak).toBe("Peak: $0.00003007, the highest 7-day median of CoinGecko's daily closes, counting days with at least $10 traded (3 or more), week to 2026-12-04. At that price your 4,088,624.9 tokens would be $122.94. You may not have held them then. That is more than the $60.00 traded in those 7 days in its one pool.");
    // At the peak still: the line stays for what the week could not take, and nothing says "at the peak".
    expect(r['since-peak']).toBeUndefined();
    expect(lines({ candles: [...week(9, ['1', '1', '1']), candle(ago(1), '100', '2')] })['since-peak']).toContain('100.0% above the peak.');
  });
});

describe('"more than everything ever traded"', () => {
  const candles = [candle(ago(90), '10000'), candle(ago(60), '1926.87')];

  it('is said when the value on the row is more than every day of every pool', () => {
    const r = lines({ candles, shown: ['21216.17', 'old'] });
    expect(r.order.slice(0, 2)).toEqual(['quiet-since', 'more-than-traded']);
    expect(r['more-than-traded']).toBe('The $21,216.17 shown at old prices is more than everything ever traded in its one pool: about $11,900 (CoinGecko daily candles, to 2026-12-07).');
    expect(lines({ candles, shown: ['11926.88', 'current'] })['more-than-traded']).toContain('The $11,926.88 CoinGecko lists is more than');
    expect(lines({ candles, shown: ['11926.87', 'old'] }).order).not.toContain('more-than-traded');
  });

  it('with history cut it is said "since", and that earlier trades may exist', () => {
    expect(lines({ candles, shown: ['21216.17', 'old'], startReached: false })['more-than-traded']).toBe(
      'The $21,216.17 shown at old prices is more than everything traded in its one pool since 2026-09-08: about $11,900 (CoinGecko daily candles, to 2026-12-07). Earlier trades may exist.',
    );
  });

  it('is not said with a pool unread, a recent page missing, or trading seen elsewhere', () => {
    const not = (patch: Partial<Case>) => lines({ candles, shown: ['21216.17', 'old'], ...patch }).order;
    for (const order of [not({ listed: 2 }), not({ more: true }), not({ recentRead: false }), not({ stamp: ago(5) })]) expect(order).not.toContain('more-than-traded');
  });

  it('on the recorded look-alike ORCA: its candles (E1) and the holding as recorded', async () => {
    const fixture = loadFixture('coingecko', 'e1-markets');
    const sample = (fixture.response.body as { tokens: { mint: string; stamp: number; pools: [string, string][]; candles: Record<string, [number, number, number][]> }[] }).tokens.find((t) => t.mint.startsWith('BBHxdV'))!;
    const at = Date.parse(fixture.provenance.capturedAt);
    const [address, created] = sample.pools[0]!;
    const pool = { address, createdAt: Math.floor(Date.parse(created) / 1000) };
    const candles = sample.candles[address]!.map(([timestamp, close, volume]) => ({ timestamp, close: fromJsonDouble(close).value, volumeUsd: fromJsonDouble(volume).value }));
    const step = pagingStep(candles, undefined, pool.createdAt);
    const record: RecordReading = { state: 'read', facts: marketFacts([{ pool, candles: new Map(candles.map((c) => [c.timestamp, c])), recentRead: true, startReached: step.done && step.startReached }], { pools: [pool], more: false }, at), pools: { listed: 1, more: false, checked: 1 } };
    const holding = (await pricedWallets()).wallets.many.valued.find((h) => h.mint === sample.mint)!;
    const balance = fromBaseUnits(holding.raw, holding.decimals!);
    const analysis = analyseRecord(record, { stamp: sample.stamp, balance, shown: { usd: holding.oldValueUsd!, basis: 'old' }, refused: false, nowMs: at });
    expect(renderRecord({ record, analysis, balance, stamp: sample.stamp, refusal: null, asOfMs: at }).map((l) => l.text)).toEqual([
      "No trades since 2026-10-19 in CoinGecko's daily candles for its one pool.",
      'The $21,216.17 shown at old prices is more than everything ever traded in its one pool: about $11,900 (CoinGecko daily candles, to 2026-12-06).',
      "The last day with at least $10 traded was 2026-10-15 (CoinGecko daily candles, its one pool). CoinGecko's own last-trade time: 2026-10-19.",
      "CoinGecko's first candle in its one pool is 2026-08-28; trades on 8 days since.",
      'CoinGecko lists 1 pool; 1 checked, as of 2026-12-06.',
    ]);
  });
});

describe('the templates', () => {
  let said: string[];
  beforeAll(() => {
    const flatten = (node: unknown): string[] => {
      if (typeof node === 'string') return [node];
      if (typeof node === 'function') return (['old', 'current'] as const).map((basis) => String((node as (...a: unknown[]) => string)('x', basis, 'x', 'x', 'x', 'x')));
      return Object.values(node as Record<string, unknown>).flatMap(flatten);
    };
    said = flatten(RECORD);
  });
  afterAll(removeTrees);

  it('hold no word SPEC 8.1 forbids, and no cause', () => {
    const forbidden = new RegExp(`(?<![\\w-])(?:${[...FORBIDDEN_WORDS, ...FORBIDDEN_PARTNERSHIP_PHRASES].join('|')})s?(?![\\w-])`, 'i');
    expect(said.length).toBeGreaterThan(25);
    for (const text of said) {
      expect(text).not.toMatch(forbidden);
      expect(text).not.toMatch(/because|due to|caused|so you|can't sell/i);
    }
  });

  it('are read by the guard: a forbidden word planted in them fails it', async () => {
    const { findings } = await copy.check(makeTree({ 'src/core/copy/record.ts': 'export const RECORD = { quietSince: (d: string) => `No trades since ${d}: a likely rug.` };\n' }));
    expect(findings.filter((f) => f.rule === 'forbidden-word')).toHaveLength(1);
  });
});
