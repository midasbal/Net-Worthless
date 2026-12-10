// What the app shows for the seeded test wallet (task n5, step 4), live and read-only: the product's own reader, enrichment, quote
// scheduler, classification, evidence, burn gate, close review and share card, over the real wallet HFMsAo7e8e... Nothing is signed or
// sent (the close review stops at its offer; the burn check only asks questions). Requests are counted and written down, never a URL
// or a key. Needs HELIUS_API_KEY and COINGECKO_API_KEY (keyless Jupiter). Notes: .raw-capture/n5-notes.txt.
//   node --env-file=/root/long-tail/.env ./node_modules/vitest/vitest.mjs run --config vitest.live.config.mts n5
import { appendFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { createCloseController } from '@client/action-controller';
import { createRpcCall, readWallet } from '@client/account-reader';
import { createBurnController } from '@client/burn-controller';
import { createEnrichment } from '@client/enrichment';
import { createExecutor } from '@client/executor';
import { createJupiterOrderClient } from '@client/jupiter-order';
import { createMarketRecords } from '@client/market-record';
import { createQuoteScheduler } from '@client/quote-scheduler';
import { createWalletSession } from '@client/wallet/session';
import { yieldToBrowser } from '@client/yield-to-browser';
import type { Mint } from '@core/address';
import { aggregate } from '@core/aggregate';
import { classify } from '@core/classify';
import { evidenceFor } from '@core/evidence';
import { holdingsOf, valueHolding } from '@core/market';
import { planQuotes } from '@core/sellable';
import { shareCard, type CardInput } from '@core/share-card';
import { createApiRoutes } from '@server/api/routes';
import { wireApi } from '@server/api/server-routes';
import { parseServerEnv } from '@server/env';
import { createServerIo } from '@server/io';

import { callCounts, spend } from '../../scripts/lib/fixture-io.mjs';
import { memory } from '../support/execution-world';
import { registryDouble, walletDouble } from '../support/wallet-double';

const OWNER = 'HFMsAo7e8euZUpPr2bRPYj1GRwictFXoQUzQHVSZqcvX';
const note = (line: string) => appendFileSync(new URL('../../.raw-capture/n5-notes.txt', import.meta.url), `${line}\n`);
const clock = { now: () => Date.now() };
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const short = (value: string) => `${value.slice(0, 4)}…${value.slice(-4)}`;
const json = (value: unknown) => JSON.stringify(value, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v));

/** Spends a request against its budget by who it goes to, writes down what it was for, and sends it. Never a URL or a key. */
function counting(real: (input: string | URL, init?: RequestInit) => Promise<Response>) {
  return async (input: string | URL, init?: RequestInit) => {
    const host = new URL(String(input), 'https://app.test').hostname;
    const [budget, purpose] = host.endsWith('helius-rpc.com')
      ? ['helius:n5', `rpc ${(JSON.parse(String(init?.body)) as { method: string }).method}`]
      : host === 'api.jup.ag'
        ? ['jupiter:n5', 'order (keyless)']
        : host.endsWith('coingecko.com')
          ? ['coingecko:n5', new URL(String(input)).pathname.split('/').slice(-2).join('/')]
          : [null, 'other'];
    const line = budget ? `${budget.split(':')[0]} ${spend(budget)}: ${purpose}` : `other: ${purpose}`;
    try {
      const response = await real(input, init);
      note(`${line}: HTTP ${response.status}`);
      return response;
    } catch (error) {
      note(`${line}: no response (${(error as Error).name})`);
      throw error;
    }
  };
}

describe('the seeded test wallet, as the app reads it now', () => {
  it('reads, values, classifies, checks the burn gate, offers the close, and makes the card', async () => {
    note(`--- ${new Date().toISOString()}`);
    const env = parseServerEnv({ COINGECKO_API_KEY: process.env['COINGECKO_API_KEY'], HELIUS_API_KEY: process.env['HELIUS_API_KEY'], JUPITER_API_KEY: 'not-used-in-n5' });
    const deps = wireApi(env, (transport) => {
      const io = createServerIo(transport, () => undefined);
      return { ...io, fetch: counting(io.fetch) };
    }, clock, (line) => {
      if (line.event === 'error') note(`  upstream: ${JSON.stringify(line)}`);
    });
    const routes = createApiRoutes(deps);
    const same = (init?: RequestInit) => ({ ...init, headers: { 'sec-fetch-site': 'same-origin', ...(init?.method === 'POST' ? { 'content-type': 'application/json' } : {}) } });
    const call = (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const request = new Request(`https://app.test${url}`, same(init));
      if (url.startsWith('/api/cg/sol-price')) return routes.solPrice(request);
      if (url.startsWith('/api/cg/token-info')) return routes.tokenInfo(request);
      if (url.startsWith('/api/cg/token-pools')) return routes.tokenPools(request);
      if (url.startsWith('/api/cg/pool-ohlcv')) return routes.poolOhlcv(request);
      if (url.startsWith('/api/cg/listings')) return routes.listings(request);
      return routes.tokens(request);
    };
    const rpc = createRpcCall({ fetch: (_url, init) => routes.rpc(new Request('https://app.test/api/rpc', same(init))), origin: '' });
    const enrichment = createEnrichment({ fetch: call, clock, sleep, random: Math.random });
    const records = createMarketRecords({ fetch: call, clock, sleep, random: Math.random });
    const jupiter = createJupiterOrderClient({ io: { fetch: counting((input, init) => fetch(input, init)), clock, sleep, random: Math.random, log: () => undefined } });

    // ---- the read ----------------------------------------------------------------------------------------------------------
    const reading = await readWallet(OWNER, { rpc, clock });
    const held = reading.accounts.filter((a) => a.amount !== null && a.amount > 0n);
    note(`read: ${reading.accounts.length} token accounts (${held.length} with a balance), pages ${reading.pages}`);
    const mints = [...new Set(held.flatMap((a) => (a.mint ? [a.mint] : [])))];
    const { readings } = await enrichment.read(mints);
    const sol = await enrichment.solPrice();
    note(`SOL price: ${sol ? `$${sol.usd.toFixed()}` : 'unavailable'}`);
    const valued = holdingsOf(reading.accounts).map((h) => valueHolding(h, readings.get(h.mint) ?? { marketData: 'unchecked' as never }));
    const plan = planQuotes(valued);
    note(`quotes: ${plan.jobs.length} asked, ${plan.skipped.size} skipped`);
    const scheduler = createQuoteScheduler({ order: jupiter.order, clock, sleep });
    const { results: quotes } = await scheduler.run(plan);

    // ---- holdings by category --------------------------------------------------------------------------------------------
    const classified = classify(reading.accounts, readings, quotes);
    for (const h of classified.holdings) {
      const token = h.reading.marketData === 'read' ? h.reading.token : null;
      const q = h.quote;
      note(`holding ${short(h.mint)} ${token ? `${token.symbol} (${token.name})` : 'unlisted'}: ${h.status}${h.why ? ` (${h.why})` : ''}; raw ${h.raw}; quote ${q.kind}${q.kind === 'noQuote' ? ` ${q.scope}` : ''}; listed ${h.listedValueUsd?.toFixed() ?? 'none'}; flags ${json(h.flags)}; burn ${h.burn}; blocks ${json(h.transferBlocks)}; notes ${json(h.rentNotes)}`);
    }
    const byStatus = classified.holdings.reduce<Record<string, number>>((n, h) => ({ ...n, [h.status]: (n[h.status] ?? 0) + 1 }), {});
    note(`by status: ${json(byStatus)}; empty accounts ${classified.empty.length}; blocked empty/unreadable ${classified.blocked.length}`);
    const input: CardInput = { reading, readings, quotes, solUsd: sol?.usd ?? null, coingeckoUnavailable: false, nowMs: Date.now(), owner: OWNER, connected: null, receipt: null, showAddress: false, solPriceSource: 'coingecko' };
    const valuation = aggregate(input);
    note(`valuation: listed ${valuation.listed.usd?.toFixed()} (${valuation.listed.count}); could sell ${valuation.couldSell.usd?.toFixed()} (${valuation.couldSell.count}); cannot sell ${valuation.cannotSell.usd?.toFixed()} (${valuation.cannotSell.count}); not counted ${json(valuation.notCounted)}; rent ${valuation.rent.lamports} lamports in ${valuation.rent.accounts} accounts`);

    // ---- evidence per holding (the delegate warning, look-alikes, other facts) ----------------------------------------------
    const infos = (await enrichment.info(mints)).readings;
    const found = (await enrichment.listings(readings)).listings;
    for (const h of classified.holdings) {
      const evidence = evidenceFor({ holding: h, solUsd: sol?.usd ?? null, info: infos.get(h.mint), listing: found.get(h.mint), nowMs: Date.now() });
      const facts = [...evidence.line.map((f) => `line: ${f.text}`), ...evidence.risk.map((f) => `risk: ${f.text}`), ...evidence.notes.map((n) => `note: ${n}`)];
      note(`evidence ${short(h.mint)}: ${facts.length > 0 ? facts.join(' | ') : 'none'}`);
    }

    // ---- the burn gate's answer per junk token -----------------------------------------------------------------------------
    const wallet = createWalletDouble();
    const session = createWalletSession(registryDouble([wallet.wallet]).registry);
    await session.connect('Phantom', OWNER);
    const base = { rpc, clock, session, sleep, random: Math.random, pause: yieldToBrowser };
    const executor = createExecutor({ ...base, storage: memory(), send: async () => Promise.reject(new Error('nothing may be sent')) });
    const burn = createBurnController({
      wallet: async () => ({ ...(await readWallet(OWNER, { rpc, clock })), accounts: held }),
      market: async (list) => (await enrichment.read(list)).readings,
      quotes: scheduler,
      records: (mint) => records.record(mint, 'recent'),
      clock,
      executor,
      session,
      coingecko: () => ({ unavailable: false, keyEnded: false }),
    });
    burn.open({ address: OWNER, ownerKind: 'wallet' }, { accounts: held, readings, quotes });
    const candidates = burn.getState().rows.map((r) => r.mint);
    note(`burn step candidates: ${candidates.length}`);
    await burn.check(candidates as Mint[]);
    for (const row of burn.getState().rows) note(`burn gate ${short(row.mint)} ${row.symbol ?? 'unlisted'}: ${row.state}${row.unlisted ? ' (unlisted)' : ''}: ${row.text}`);

    // ---- the close offer ---------------------------------------------------------------------------------------------------
    const close = createCloseController({ ...base, executor });
    const prepared = await close.prepare({ address: OWNER, ownerKind: 'wallet' });
    if (prepared.kind === 'offer') {
      const { review } = prepared;
      note(`close offer: ${review.accounts.length} accounts in ${review.transactions} transactions, ${review.walletRequests} wallet requests; rent ${review.rentLamports}, fee ${review.feeLamports} (at most ${review.maxFeeLamports})`);
      note(`button: ${review.button}`);
      for (const line of review.lines) note(`close line: ${line}`);
      const reasons = new Map<string, number>();
      for (const l of review.leftOut) reasons.set(l.reason, (reasons.get(l.reason) ?? 0) + 1);
      note(`left out: ${review.leftOut.length} ${json([...reasons])}`);
    } else note(`close: ${prepared.kind}: ${prepared.explanation}`);

    // ---- the card ----------------------------------------------------------------------------------------------------------
    const card = shareCard(input);
    if (card.kind === 'card') {
      note(`card slot: ${card.headline?.fields.slot ?? 'none'}; fields ${json(card.headline?.fields)}`);
      for (const line of card.lines) note(`card | ${line}`);
    } else note(`no card: ${card.reason}`);
    note(`totals: ${json(Object.fromEntries(Object.entries(callCounts() as Record<string, number>).filter(([k]) => k.endsWith(':n5'))))}`);
    expect(reading.accounts.length).toBeGreaterThan(0);
  }, 600_000);
});

function createWalletDouble() {
  return walletDouble({ addresses: [OWNER], sign: () => Promise.reject(Object.assign(new Error('User rejected the request.'), { code: 4001 })) });
}
