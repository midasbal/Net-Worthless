// R2.5: token information for gap rows. The real route and CoinGecko client over the answers recorded live (r25-info-*), and the
// browser client on top.
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

import { beforeAll, describe, expect, it } from 'vitest';

import { createEnrichment } from '@client/enrichment';
import type { Mint } from '@core/address';
import type { GapRow, Valuation } from '@core/aggregate';
import { parseDecimal } from '@core/money';
import { infoTargets, type InfoReading } from '@core/token-info';

import { makeApi } from './support/api';
import { FIXTURE_ROOT, loadFixture } from './support/fixtures';
import { addressFrom } from './support/token-bytes';
import { finishedValuation, pricedWallets } from './support/recorded-wallets';

const recorded = readdirSync(join(FIXTURE_ROOT, 'coingecko'))
  .filter((f) => f.startsWith('r25-info-'))
  .map((f) => loadFixture('coingecko', f.replace(/\.json$/, '')));
const mintOf = (path: string) => path.split('/').at(-2)!;
const answers = new Map(recorded.map((f) => [mintOf(f.provenance.path), { status: f.response.status, headers: {}, bodyText: f.response.bodyText ?? JSON.stringify(f.response.body) }]));
const mint = (prefix: string) => [...answers.keys()].find((m) => m.startsWith(prefix))!;
const UNLISTED = () => mint('HkYhgs');

interface World {
  asked: string[];
  /** Requests from the browser client to our own route. */
  routed: number;
  now: number;
  info: ReturnType<typeof createEnrichment>['info'];
}
function world(reply: (mint: string, n: number) => { status: number; body?: unknown; bodyText?: string } | undefined = (m) => answers.get(m)): World {
  const w = { asked: [] as string[], routed: 0, now: 1_800_000_000_000 } as World;
  const api = makeApi({
    coingecko: (_body, call) => {
      const { pathname } = new URL(call.url);
      // The breaker's own probe, after failures.
      if (!pathname.endsWith('/info')) return { status: 500, body: {} };
      w.asked.push(mintOf(pathname));
      return reply(mintOf(pathname), w.asked.length) ?? { status: 400, body: {} };
    },
  });
  w.info = createEnrichment({ fetch: (input, init) => (w.routed++, api.routes.tokenInfo(new Request(`https://app.test${String(input)}`, init))), clock: { now: () => w.now }, sleep: async () => {}, random: () => 0.5 }).info;
  return w;
}
const state = (readings: ReadonlyMap<string, InfoReading>, m: string) => readings.get(m)?.state;

describe('which rows are asked about', () => {
  const row = (n: number, gap: string, listed: string, outcome: GapRow['outcome'] = 'sells') => ({ mint: `m${n}` as Mint, gapUsd: parseDecimal(gap), listedUsd: parseDecimal(listed), outcome }) as GapRow;
  const valuation = (rows: GapRow[], done = 3, asked = 3, old: number[] = []) => ({ progress: { asked, done, complete: done === asked }, gap: { rows }, oldPrices: { ranked: old.map((n) => `old${n}` as Mint) } }) as unknown as Valuation;

  it('the first eight gap rows, those that owe an evidence line before ordinary ones', () => {
    // m1 is the largest gap but ordinary (1 % under); m2 to m10 owe a line.
    const rows = [row(1, '100', '10000'), ...[2, 3, 4, 5, 6, 7, 8].map((n) => row(n, String(50 - n), '100')), row(9, '2', '2', 'no-quote'), row(10, '1', '10'), row(11, '0.5', '1000')];
    expect(infoTargets(valuation(rows))).toEqual([2, 3, 4, 5, 6, 7, 8, 9].map((n) => `m${n}`));
    expect(infoTargets(valuation(rows.slice(0, 3)))).toEqual(['m2', 'm3', 'm1']);
  });

  it('nothing while quotes are still arriving, or without a gap to speak of', () => {
    expect(infoTargets(valuation([row(1, '9', '10')], 2, 3))).toEqual([]);
    expect(infoTargets(valuation([], 3, 3))).toEqual([]);
  });

  it('keeps two of the eight for the largest old-price holdings, and gives them what the gap rows leave', () => {
    const rows = Array.from({ length: 9 }, (_, i) => row(i + 1, String(20 - i), '100'));
    expect(infoTargets(valuation(rows, 3, 3, [1, 2, 3, 4]))).toEqual(['old1', 'old2', 'm1', 'm2', 'm3', 'm4', 'm5', 'm6']);
    expect(infoTargets(valuation(rows.slice(0, 3), 3, 3, [1, 2, 3, 4]))).toEqual(['old1', 'old2', 'm1', 'm2', 'm3', 'old3', 'old4']);
    expect(infoTargets(valuation(rows, 3, 3, [1]))).toEqual(['old1', 'm1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7']);
    // No gap to speak of (no SOL price): the old-price holdings are still asked about.
    expect(infoTargets({ ...valuation([], 3, 3, [1, 2, 3]), gap: null })).toEqual(['old1', 'old2', 'old3']);
  });

  it('the recorded wallets', async () => {
    const { at, wallets } = await pricedWallets();
    const targets = Object.fromEntries((['many', 'tidy', 't22'] as const).map((id) => [id, infoTargets(finishedValuation(wallets[id], id, at)).map((m) => m.slice(0, 6))]));
    expect(targets).toEqual({
      // The two largest old prices first ($21,216 of it is the first one).
      many: ['BBHxdV', 'LDTqtA', 'CvB1zt', '9vMJfx', 'CRMaDA', 'CKfats', 'J8PSdN', 'HnnGv3'],
      tidy: ['4CxjZy', '5UUH9R', 'Ai66LH', '7vfCXT', 'AUuCEH'],
      t22: expect.any(Array) as unknown,
    });
    expect(targets['t22']).toMatchSnapshot();
  });
});

describe('asking', () => {
  let all: string[];
  beforeAll(() => {
    all = [...answers.keys()];
  });

  it('reads what CoinGecko recorded, and "no information" for a token it does not know', async () => {
    const w = world();
    const { readings } = await w.info(all);
    expect(state(readings, UNLISTED())).toBe('none');
    const facts = (prefix: string) => {
      const r = readings.get(mint(prefix))!;
      return r.state === 'read' ? { ...r.facts, top10SharePercent: r.facts.top10SharePercent?.toFixed(), gtScore: r.facts.gtScore?.toFixed(1), holdersAsOf: new Date(r.facts.holdersAsOf!).toISOString() } : r.state;
    };
    expect(facts('CvB1zt')).toEqual({ gtScore: '41.8', holderCount: 1942, holdersAsOf: '2026-12-07T12:12:56.000Z', top10SharePercent: '97.1023', mintAuthority: 'yes', freezeAuthority: 'no' });
    // CoinGecko has no authority data for this one (its mint has both): unknown, never "no".
    expect(facts('CRMaDA')).toMatchObject({ mintAuthority: 'unknown', freezeAuthority: 'unknown', holdersAsOf: '2026-12-05T04:54:30.000Z' });
  });

  it('asks each mint once: repeats, concurrent callers and "no information" included, for the cache time', async () => {
    const w = world();
    await Promise.all([w.info([...all, ...all]), w.info(all)]);
    await w.info(all);
    expect([...w.asked].sort()).toEqual([...all].sort());
    w.now += 300_000;
    await w.info(all.slice(0, 1));
    expect(w.asked).toHaveLength(all.length + 1);
  });

  it('a failure is not kept and is not "no information"', async () => {
    const w = world((m, n) => (n === 1 ? { status: 400, body: {} } : answers.get(m)));
    const one = [mint('CvB1zt')];
    expect(state((await w.info(one)).readings, one[0]!)).toBe('unchecked');
    expect(state((await w.info(one)).readings, one[0]!)).toBe('read');
  });

  it('an answer about another token, or with a figure that cannot be right, is not believed', async () => {
    const body = JSON.parse(answers.get(mint('CvB1zt'))!.bodyText) as { data: { attributes: Record<string, unknown> } };
    const attributes = body.data.attributes;
    const other = world(() => ({ status: 200, body }));
    expect(state((await other.info([mint('XsDoVf')])).readings, mint('XsDoVf'))).toBe('unchecked');
    Object.assign(attributes, { gt_score: 250, holders: { count: 5, distribution_percentage: { top_10: '140' }, last_updated: 'soon' } });
    const wrong = world(() => ({ status: 200, body }));
    const reading = (await wrong.info([mint('CvB1zt')])).readings.get(mint('CvB1zt'))!;
    expect(reading).toMatchObject({ state: 'read', facts: { gtScore: null, top10SharePercent: null, holdersAsOf: null, holderCount: 5 } });
  });

  it('stops asking once CoinGecko is declared unavailable', async () => {
    const w = world(() => ({ status: 503, body: {} }));
    const many = Array.from({ length: 40 }, (_, i) => addressFrom(i + 1));
    const result = await w.info(many);
    expect(result.unavailable).toBe(true);
    // Four go at once, each retried; once one is told "unavailable", the rest are never sent.
    expect(w.routed).toBeLessThanOrEqual(12);
    expect([...result.readings.values()].every((r) => r.state === 'unchecked')).toBe(true);
  });
});
