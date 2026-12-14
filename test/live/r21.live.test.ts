// R2.1 live (test:live): the holdings of three public wallets priced through our own route and CoinGecko client. The tidy and
// Token-2022 wallets are read from the chain now; the spam-heavy one is its recorded reading (a live read of 400 accounts would
// not fit the Helius budget). Each CoinGecko answer is recorded as a fixture (r21-*), which the offline test replays. Needs
// COINGECKO_API_KEY and HELIUS_API_KEY (read by name). Notes (no key, no URL) go to .raw-capture/r21-notes.txt.
//   node --env-file=/root/long-tail/.env ./node_modules/vitest/vitest.mjs run --config vitest.live.config.mts r21
import { appendFileSync, writeFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { createRpcCall, readWallet } from '@client/account-reader';
import { createEnrichment } from '@client/enrichment';
import { holdingsOf, valueHolding, type ValuedHolding } from '@core/market';
import { sum, type Decimal } from '@core/money';
import { createLimiter } from '@server/api/framework';
import { createApiRoutes } from '@server/api/routes';
import { createCoinGeckoClient } from '@server/clients/coingecko';
import { createHeliusClient } from '@server/clients/helius';
import { createJupiterBuildClient } from '@server/clients/jupiter-build';
import { createHealthBoard } from '@server/health';
import { createServerIo } from '@server/io';

import { callCounts, capture, pickHeaders, responseBlock, spend } from '../../scripts/lib/fixture-io.mjs';
import { readRecorded, WALLETS } from '../support/reader';
import { COINGECKO_API } from '@server/upstream-origins';

const NOTES = new URL('../../.raw-capture/r21-notes.txt', import.meta.url);
const note = (line: string) => appendFileSync(NOTES, `${line}\n`);
const calls = (name: string) => (callCounts() as Record<string, number>)[name] ?? 0;

const io = createServerIo('direct', () => undefined);
const recording = { wallet: '', n: 0 };
/** Counts every CoinGecko request and records what it answered. */
const cgFetch = async (input: string | URL, init?: RequestInit) => {
  spend('coingecko:r21');
  const response = await io.fetch(input, init);
  const text = await response.clone().text();
  const url = new URL(String(input));
  if (recording.wallet) {
    recording.n += 1;
    capture('coingecko', `r21-${recording.wallet}-${recording.n}`, { origin: url.origin, method: 'GET', path: url.pathname, query: Object.fromEntries(url.searchParams), script: 'test/live/r21.live.test.ts', response: responseBlock(response.status, pickHeaders(response.headers), text) });
  }
  return response;
};
const clock = { now: () => Date.now() };
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const routes = createApiRoutes({
  clock,
  limiter: createLimiter(clock),
  log: () => undefined,
  helius: createHeliusClient({ apiKey: process.env['HELIUS_API_KEY'] ?? '', io: { ...io, fetch: (input: string | URL, init?: RequestInit) => (spend('helius:r21'), io.fetch(input, init)) } }),
  coingecko: createCoinGeckoClient({ apiKey: process.env['COINGECKO_API_KEY'] ?? '', io: { ...io, fetch: cgFetch } }),
  jupiterBuild: createJupiterBuildClient({ apiKey: 'not-used-in-r21', io: createServerIo('framework', () => undefined) }),
  board: createHealthBoard(),
});
const rpc = createRpcCall({ fetch: (_url, init) => routes.rpc(new Request('https://app.test/api/rpc', init)), origin: '' });
const enrichment = createEnrichment({
  fetch: (input, init) => (String(input).endsWith('/api/cg/sol-price') ? routes.solPrice(new Request(`https://app.test${String(input)}`, init)) : routes.tokens(new Request(`https://app.test${String(input)}`, { ...init, headers: { 'content-type': 'application/json' } }))),
  clock,
  sleep,
  random: Math.random,
});

const dollars = (v: Decimal) => `$${v.toFixed(2)}`;
const row = (h: ValuedHolding) => {
  const r = h.reading;
  const value = h.listedValueUsd ?? h.oldValueUsd;
  return r.marketData === 'read' ? `${h.mint} ${r.token.symbol} shown ${h.shown?.value.toFixed()} price ${r.price?.usd.toFixed()} ${r.price?.status} value ${value ? dollars(value) : 'none'} reserve ${r.token.totalReserveUsd ? dollars(r.token.totalReserveUsd) : 'none'}` : `${h.mint} ${h.marketData}`;
};

describe('R2.1 live: three wallets priced', { timeout: 200_000 }, () => {
  it('prices every holding, and records what CoinGecko answered', async () => {
    const sol = await enrichment.solPrice();
    note(`SOL ${sol?.usd.toFixed()} at ${new Date(sol?.fetchedAt ?? 0).toISOString()}`);
    const all: Record<string, unknown> = {};
    for (const id of ['tidy', 't22', 'many'] as const) {
      const recorded = (await readRecorded(id)).reading;
      const reading = id === 'many' ? recorded : await readWallet(WALLETS[id], { rpc, clock });
      const held = holdingsOf(reading.accounts);
      const same = JSON.stringify(held.map((h) => h.mint).sort()) === JSON.stringify(holdingsOf(recorded.accounts).map((h) => h.mint).sort());
      Object.assign(recording, { wallet: id, n: 0 });
      const before = calls('coingecko:r21');
      const { readings, unavailable } = await enrichment.read(held.map((h) => h.mint));
      const valued = held.map((h) => valueHolding(h, readings.get(h.mint) as never));
      const count = (test: (h: ValuedHolding) => boolean) => valued.filter(test).length;
      const price = (h: ValuedHolding) => (h.reading.marketData === 'read' ? h.reading.price : null);
      const listed = sum(valued.flatMap((h) => (h.listedValueUsd ? [h.listedValueUsd] : [])));
      const old = sum(valued.flatMap((h) => (h.oldValueUsd ? [h.oldValueUsd] : [])));
      note(`${id}: ${id === 'many' ? 'recorded' : 'live'} reading${id === 'many' ? '' : same ? ' (same mints as recorded)' : ' (mints differ from recorded)'}; ${held.length} holdings; CoinGecko calls ${calls('coingecko:r21') - before} (recorded ${recording.n}); current ${count((h) => price(h)?.status === 'current')} (of them from the default answer ${count((h) => price(h)?.status === 'current' && price(h)?.lastTradeAt === null)}), old ${count((h) => price(h)?.status === 'old')}, row without price ${count((h) => h.marketData === 'read' && price(h) === null)}, unlisted ${count((h) => h.marketData === 'unlisted')}, unreadable ${count((h) => h.marketData === 'unreadable')}, unchecked ${count((h) => h.marketData === 'unchecked')}; decimals mismatch ${count((h) => h.decimalsMismatch)}; CoinGecko lists ${dollars(listed)}; at old prices ${dollars(old)}; unavailable ${unavailable}`);
      const by = [...valued].filter((h) => h.listedValueUsd).sort((a, b) => (b.listedValueUsd as Decimal).cmp(a.listedValueUsd as Decimal));
      for (const h of by.slice(0, 5)) note(`  top: ${row(h)}`);
      for (const h of by.filter((x) => x.reading.marketData === 'read' && x.reading.token.totalReserveUsd && (x.listedValueUsd as Decimal).gt(x.reading.token.totalReserveUsd))) note(`  more than its whole reserve: ${row(h)}`);
      for (const h of valued.filter((x) => x.shown && x.shown.basis !== 'raw')) note(`  scaled: ${row(h)} raw ${h.raw}`);
      all[id] = valued.map((h) => ({ mint: h.mint, raw: String(h.raw), decimals: h.decimals, listed: h.listedValueUsd?.toFixed() ?? null, old: h.oldValueUsd?.toFixed() ?? null, state: h.marketData }));
      expect(count((h) => h.marketData === 'unchecked')).toBe(0);
    }
    writeFileSync(new URL('../../.raw-capture/r21-valued.json', import.meta.url), JSON.stringify(all));
    note(`calls: CoinGecko ${calls('coingecko:r21')} of 30, Helius ${calls('helius:r21')} of 10; origin ${COINGECKO_API.origin}`);
  });
});
