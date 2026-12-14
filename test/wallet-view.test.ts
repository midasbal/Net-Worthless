// The wallet view (client/wallet-view): its figures are the engine's, for every recorded wallet; a replaced address is dropped;
// large wallets are not recomputed on every answer; failures and fallback are said as what they are.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { beforeAll, describe, expect, it } from 'vitest';

import { createEnrichment } from '@client/enrichment';
import { createQuoteScheduler } from '@client/quote-scheduler';
import { createWalletView, type WalletView } from '@client/wallet-view';
import { aggregate } from '@core/aggregate';
import { classify } from '@core/classify';
import type { QuoteResult } from '@core/domain';
import { holdingsOf, UNCHECKED, valueHolding } from '@core/market';
import { planQuotes } from '@core/sellable';
import { UpstreamError } from '@core/upstream-error';

import { finishedQuotes, pricedWallets } from './support/recorded-wallets';
import { readRecorded, WALLETS, type WalletId } from './support/reader';
import { recordedOrder, viewWorld, type ViewWorldOptions } from './support/view-world';

const IDS: readonly WalletId[] = ['tidy', 't22', 'many'];
let priced: Awaited<ReturnType<typeof pricedWallets>>;
const recorded = new Map<WalletId, ReadonlyMap<string, QuoteResult>>();

beforeAll(async () => {
  priced = await pricedWallets();
  for (const id of IDS) recorded.set(id, finishedQuotes(priced.wallets[id], id, priced.at).quotes);
});

const io = () => ({ clock: { now: () => priced.at }, sleep: async () => {}, random: () => 0.5 });

function start(id: WalletId, options: ViewWorldOptions & { publishEveryMs?: number } = {}) {
  const world = viewWorld(id, options);
  const view = createWalletView({ fetch: world.fetch, ...io(), order: recordedOrder(recorded.get(id)!), ...(options.publishEveryMs === undefined ? {} : { publishEveryMs: options.publishEveryMs }) });
  const seen: WalletView[] = [];
  view.subscribe(() => seen.push(view.view()));
  return { world, view, seen };
}

/** The same wallet, computed by calling the engine's parts directly. */
async function byHand(id: WalletId) {
  const world = viewWorld(id);
  const enrichment = createEnrichment({ fetch: world.fetch, ...io() });
  const { reading } = await readRecorded(id);
  const mints = holdingsOf(reading.accounts).map((h) => h.mint);
  const sol = await enrichment.solPrice();
  const { readings } = await enrichment.read(mints);
  const valued = holdingsOf(reading.accounts).map((h) => valueHolding(h, readings.get(h.mint) ?? UNCHECKED));
  const scheduler = createQuoteScheduler({ order: recordedOrder(recorded.get(id)!), clock: io().clock, sleep: io().sleep });
  const { results } = await scheduler.run(planQuotes(valued));
  const valuation = aggregate({ reading, readings, quotes: results, solUsd: sol!.usd, coingeckoUnavailable: false, nowMs: priced.at });
  return { reading, valuation, classification: classify(reading.accounts, readings, results) };
}

describe.each(IDS)('the recorded wallet %s', (id) => {
  it('has the figures the engine computes for it', async () => {
    const [{ view }, engine] = [start(id), await byHand(id)];
    await view.open(WALLETS[id]);
    const shown = view.view();
    expect(shown.phase).toBe('ready');
    expect(shown.valuation).toEqual(engine.valuation);
    expect(shown.rows.map((r) => [r.holding.mint, r.holding.status, r.holding.quote])).toEqual(engine.classification.holdings.map((h) => [h.mint, h.status, h.quote]));
    expect(shown.emptyAccounts).toBe(engine.classification.empty.length);
    expect(shown.quoted.done).toBe(shown.quoted.total);
    expect(shown.valuation!.listed.usd).not.toBeNull();
  });
});

describe('the wallet view', () => {
  it('goes through its phases in order, and shows listed values before any quote', async () => {
    const { view, seen } = start('tidy', { publishEveryMs: 0 });
    await view.open(WALLETS.tidy);
    const phases = seen.map((v) => v.phase).filter((phase, i, all) => phase !== all[i - 1]);
    expect(phases).toEqual(['reading', 'pricing', 'quoting', 'ready']);
    const first = seen.find((v) => v.phase === 'quoting' && v.quoted.done === 0)!;
    expect(first.valuation!.listed.usd).not.toBeNull();
    expect(first.valuation!.couldSell.complete).toBe(false);
  });

  it('hands out nothing of the wallet while it still says it is reading', async () => {
    const { view, seen } = start('many', { publishEveryMs: 0 });
    await view.open(WALLETS.many);
    for (const one of seen.filter((v) => v.phase === 'reading')) expect([one.reading, one.valuation, one.rows.length]).toEqual([null, null, 0]);
  });

  it('gathers answers instead of recomputing on each one', async () => {
    const world = viewWorld('many');
    const waits: (() => void)[] = [];
    const view = createWalletView({ fetch: world.fetch, ...io(), sleep: () => new Promise<void>((resolve) => waits.push(resolve)), order: recordedOrder(recorded.get('many')!) });
    let published = 0;
    view.subscribe(() => (published += 1));
    await view.open(WALLETS.many);
    expect(view.view().quoted.total).toBeGreaterThan(20);
    // One for each phase and the few that pass the gate, not one per quote.
    expect(published).toBeLessThan(10);
    expect(view.view().phase).toBe('ready');
  });

  it('drops what was asked for an address that has been replaced', async () => {
    const world = viewWorld('tidy');
    const view = createWalletView({ fetch: world.fetch, ...io(), order: recordedOrder(recorded.get('tidy')!) });
    const first = view.open(WALLETS.tidy);
    view.close();
    await first;
    expect(view.view().phase).toBe('idle');
    expect(view.view().rows).toEqual([]);
  });

  it('refuses what is not an address without asking anything', async () => {
    const { world, view } = start('tidy');
    await view.open('not-an-address');
    expect(view.view()).toMatchObject({ phase: 'failed', failure: 'invalid-address' });
    expect(world.asked).toEqual([]);
  });

  it('says a wallet could not be read, and reads it when asked again', async () => {
    let broken = true;
    const { view } = start('tidy', { helius: () => (broken ? { status: 500, body: {} } : undefined) });
    await view.open(WALLETS.tidy);
    expect(view.view()).toMatchObject({ phase: 'failed', failure: 'unreadable', valuation: null });
    broken = false;
    await view.open(WALLETS.tidy);
    expect(view.view().phase).toBe('ready');
  });

  it('sends the address to our RPC route and to nothing else', async () => {
    const { world, view } = start('tidy');
    await view.open(WALLETS.tidy);
    const carrying = world.asked.filter((c) => c.path.includes(WALLETS.tidy) || c.body.includes(WALLETS.tidy)).map((c) => c.path);
    expect([...new Set(carrying)]).toEqual(['/api/rpc']);
  });

  it('reads a market record when a row is opened, and may try again after a failed one', async () => {
    const { view, world } = start('tidy');
    await view.open(WALLETS.tidy);
    const mint = view.view().rows[0]!.holding.mint;
    const lists = () => world.asked.filter((c) => c.path.startsWith('/api/cg/token-pools')).length;
    await view.openRecord(mint);
    // Token pools are not part of these recordings, so the record says it could not be read, in the engine's words.
    const record = view.view().records.get(mint)!;
    expect(record).toMatchObject({ state: 'done', outcome: 'unavailable', series: [] });
    expect(record.state === 'done' && record.lines.length).toBeGreaterThan(0);
    const before = lists();
    await view.openRecord(mint);
    expect(lists()).toBeGreaterThan(before);
  });

  it('shows Jupiter\'s prices and no CoinGecko figure while CoinGecko is unavailable', async () => {
    const world = viewWorld('tidy');
    const gone = () => new Response(JSON.stringify({ error: { code: 'coingecko_unavailable', message: '', reason: 'key-ended' } }), { status: 503 });
    const view = createWalletView({ fetch: async (input, init) => (String(input).startsWith('/api/cg/') ? gone() : world.fetch(input, init)), ...io(), order: recordedOrder(recorded.get('tidy')!) });
    await view.open(WALLETS.tidy);
    const shown = view.view();
    expect(shown.phase).toBe('ready');
    expect(shown.coingecko).toEqual({ unavailable: true, keyEnded: true });
    expect(shown.valuation!.listed.usd).toBeNull();
    expect(shown.pricedAt).toBeNull();
    expect(shown.jupiterPrices).not.toBeNull();
    expect(shown.rows.every((r) => r.holding.reading.marketData === 'unchecked')).toBe(true);
  });

  it('keeps the earlier quote, with its time, when a refresh fails', async () => {
    const answers = recordedOrder(recorded.get('tidy')!);
    let down = false;
    const world = viewWorld('tidy');
    const view = createWalletView({ fetch: world.fetch, ...io(), order: async (request) => (down ? Promise.reject(new UpstreamError('jupiter-order', 'timeout')) : answers(request)) });
    await view.open(WALLETS.tidy);
    const before = view.view().valuation!.couldSell.lamports;
    down = true;
    await view.refreshQuotes();
    expect(view.view()).toMatchObject({ phase: 'ready', refreshing: false });
    expect(view.view().valuation!.couldSell.lamports).toBe(before);
  });
});

it('the page loads the view with one import() and nothing of the engine before it', () => {
  // The code without its comments, one of which names the call.
  const shell = readFileSync(join(__dirname, '..', 'src', 'ui', 'check', 'CheckApp.tsx'), 'utf8').replace(/^\s*\/\/.*$/gm, '');
  expect(shell.match(/\bimport\(/g)).toHaveLength(1);
  expect(shell).not.toMatch(/from '@client\/|from '\.\/screen\//);
});
