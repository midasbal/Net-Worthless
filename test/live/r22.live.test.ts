// R2.2 live (test:live). Needs COINGECKO_API_KEY and HELIUS_API_KEY (read by name); Jupiter is keyless. Nothing is sent.
// Notes (no key, no URL) go to .raw-capture/r22-notes.txt.
//   node --env-file=/root/long-tail/.env ./node_modules/vitest/vitest.mjs run --config vitest.live.config.mts r22 -t <part>
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { createRpcCall, readWallet } from '@client/account-reader';
import { createEnrichment } from '@client/enrichment';
import { createJupiterOrderClient } from '@client/jupiter-order';
import { createQuoteScheduler } from '@client/quote-scheduler';
import { holdingsOf, valueHolding, type ValuedHolding } from '@core/market';
import { lamportsUsd, planQuotes } from '@core/sellable';
import { fromBaseUnits, mul, sum, type Decimal } from '@core/money';
import { createLimiter } from '@server/api/framework';
import { createApiRoutes } from '@server/api/routes';
import { createCoinGeckoClient } from '@server/clients/coingecko';
import { createHeliusClient } from '@server/clients/helius';
import { createJupiterBuildClient } from '@server/clients/jupiter-build';
import { createHealthBoard } from '@server/health';
import { createServerIo } from '@server/io';

import { callCounts, spend } from '../../scripts/lib/fixture-io.mjs';
import { readRecorded, WALLETS } from '../support/reader';

const NOTES = new URL('../../.raw-capture/r22-notes.txt', import.meta.url);
const note = (line: string) => appendFileSync(NOTES, `${line}\n`);
const calls = (name: string) => (callCounts() as Record<string, number>)[name] ?? 0;
const SOL = 'So11111111111111111111111111111111111111112';

const io = createServerIo('direct', () => undefined);
const clock = { now: () => Date.now() };
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const counted = (name: string) => ({ ...io, fetch: (input: string | URL, init?: RequestInit) => (spend(name), io.fetch(input, init)) });
const routes = createApiRoutes({
  clock,
  limiter: createLimiter(clock),
  log: () => undefined,
  helius: createHeliusClient({ apiKey: process.env['HELIUS_API_KEY'] ?? '', io: counted('helius:r22') }),
  coingecko: createCoinGeckoClient({ apiKey: process.env['COINGECKO_API_KEY'] ?? '', io: counted('coingecko:r22') }),
  jupiterBuild: createJupiterBuildClient({ apiKey: 'not-used-in-r22', io: createServerIo('framework', () => undefined) }),
  board: createHealthBoard(),
});
const rpc = createRpcCall({ fetch: (_url, init) => routes.rpc(new Request('https://app.test/api/rpc', init)), origin: '' });
const enrichment = createEnrichment({
  fetch: (input, init) => (String(input).endsWith('/api/cg/sol-price') ? routes.solPrice(new Request(`https://app.test${String(input)}`, init)) : routes.tokens(new Request(`https://app.test${String(input)}`, { ...init, headers: { 'content-type': 'application/json' } }))),
  clock,
  sleep,
  random: Math.random,
});
/** The product's keyless client over the real network, every request counted against the quote budget. */
const jupiter = createJupiterOrderClient({
  io: {
    fetch: async (input, init) => {
      spend('jupiter:r22');
      const response = await fetch(input, init);
      // What Jupiter says when it does not answer with a quote: to know which messages exist.
      if (response.status !== 200) note(`  (Jupiter HTTP ${response.status} for ${new URL(String(input)).searchParams.get('inputMint')} amount ${new URL(String(input)).searchParams.get('amount')}: ${(await response.clone().text()).replace(/"requestId":"[^"]*",?/, '').slice(0, 160)})`);
      return response;
    },
    clock,
    sleep,
    random: Math.random,
    log: () => undefined,
  },
});

const dollars = (v: Decimal) => `$${v.toFixed(2)}`;

describe('R2.2 live: carry-over a, the Token-2022 wallet value', { timeout: 120_000 }, () => {
  it('a fresh read, a second CoinGecko call and a full-balance quote of the two largest', async () => {
    const reading = await readWallet(WALLETS.t22, { rpc, clock });
    const held = holdingsOf(reading.accounts);
    const { readings } = await enrichment.read(held.map((h) => h.mint));
    const valued = held.map((h) => valueHolding(h, readings.get(h.mint)!)).sort((a, b) => (b.listedValueUsd ?? fromBaseUnits(0n, 0)).cmp(a.listedValueUsd ?? fromBaseUnits(0n, 0)));
    const total = sum(valued.flatMap((h) => (h.listedValueUsd ? [h.listedValueUsd] : [])));
    const sol = (await enrichment.solPrice())!;
    note(`t22 now: owner kind ${reading.ownerKind}; listed ${dollars(total)}; SOL $${sol.usd.toFixed()}`);
    for (const h of valued.slice(0, 3)) note(`  ${h.mint} raw ${h.raw} decimals ${h.decimals} shown ${h.shown?.value.toFixed()} value ${h.listedValueUsd && dollars(h.listedValueUsd)}`);
    for (const h of valued.slice(0, 2)) {
      const q = await jupiter.order({ inputMint: h.mint, outputMint: SOL, amount: h.raw });
      const usd = q.kind === 'ok' ? mul(fromBaseUnits(q.outAmount, 9), sol.usd) : null;
      note(`  full-balance quote of ${h.mint}: ${usd ? `${dollars(usd)} (impact ${q.kind === 'ok' ? q.priceImpact?.toFixed(4) : ''}, router ${q.kind === 'ok' ? q.router : ''}), listed ${dollars(h.listedValueUsd!)}` : 'no quote'}`);
    }
    note(`  calls: CoinGecko ${calls('coingecko:r22')}, Helius ${calls('helius:r22')}, Jupiter ${calls('jupiter:r22')}`);
    expect(valued[0]?.listedValueUsd).toBeTruthy();
  });
});

describe('R2.2 live: quoting three wallets', { timeout: 400_000 }, () => {
  it('quotes the top 30 of the spam-heavy wallet, then the tidy and Token-2022 wallets', async () => {
    // The 30 largest of 4mAeCB as R2.1 priced it today: current values first, then old ones.
    const morning = (JSON.parse(readFileSync(new URL('../../.raw-capture/r21-valued.json', import.meta.url), 'utf8')) as { many: { mint: string; listed: string | null; old: string | null }[] }).many;
    const rank = (h: (typeof morning)[number]) => [h.listed ? 1 : 0, Number(h.listed ?? h.old ?? 0)] as const;
    const top = new Set(morning.filter((h) => h.listed ?? h.old).sort((a, b) => rank(b)[0] - rank(a)[0] || rank(b)[1] - rank(a)[1]).slice(0, 30).map((h) => h.mint));
    const wallets = [];
    for (const id of ['many', 'tidy', 't22'] as const) {
      const all = holdingsOf((await readRecorded(id)).reading.accounts);
      wallets.push({ id, held: id === 'many' ? all.filter((h) => top.has(h.mint)) : all });
    }
    const { readings } = await enrichment.read(wallets.flatMap((w) => w.held.map((h) => h.mint)));
    const sol = (await enrichment.solPrice())!;
    const scheduler = createQuoteScheduler({ order: jupiter.order, clock, sleep });
    const out: Record<string, unknown> = {};
    for (const { id, held } of wallets) {
      const valued = held.map((h) => valueHolding(h, readings.get(h.mint)!));
      const plan = planQuotes(valued);
      const before = calls('jupiter:r22');
      const started = Date.now();
      let firstThirty = 0;
      let firstOne = 0;
      const { results, done } = await scheduler.run(plan, {
        onProgress: (p) => {
          if (p.done === 1 && !firstOne) firstOne = Date.now() - started;
          if (!firstThirty && p.done >= Math.min(30, p.total)) firstThirty = Date.now() - started;
        },
      });
      const money = (h: ValuedHolding) => {
        const r = results.get(h.mint);
        return r?.kind === 'ok' ? lamportsUsd(r.sellable, sol.usd) : null;
      };
      const total = (list: readonly (Decimal | null)[]) => dollars(sum(list.flatMap((v) => (v ? [v] : []))));
      const kinds = [...results.values()].reduce<Record<string, number>>((n, r) => {
        const key = r.kind === 'noQuote' ? `noQuote ${r.scope}` : r.kind === 'skipped' ? `skipped ${r.reason}` : r.kind;
        return { ...n, [key]: (n[key] ?? 0) + 1 };
      }, {});
      note(`${id}: ${held.length} holdings, ${plan.jobs.length} asked, ${done} answered with ${calls('jupiter:r22') - before} quotes; first row ${firstOne} ms, first ${Math.min(30, plan.jobs.length)} rows ${firstThirty} ms; ${JSON.stringify(kinds)}`);
      note(`  CoinGecko lists ${total(valued.map((h) => h.listedValueUsd))} (old prices ${total(valued.map((h) => h.oldValueUsd))}); sellable ${total(valued.map(money))}, of it for current-priced ${total(valued.filter((h) => h.listedValueUsd).map(money))} against ${total(valued.filter((h) => h.listedValueUsd && money(h)).map((h) => h.listedValueUsd))} listed for the same`);
      for (const h of valued) {
        const r = results.get(h.mint);
        const sellable = money(h);
        const symbol = h.reading.marketData === 'read' ? h.reading.token.symbol : h.marketData;
        const over = sellable && h.listedValueUsd && sellable.gt(h.listedValueUsd.times(fromBaseUnits(105n, 2)));
        const unsold = h.listedValueUsd && (r?.kind === 'noQuote' || r?.kind === 'error');
        if (over || unsold) note(`  ${over ? 'ABOVE listed by >5%' : `listed, ${r?.kind}${r?.kind === 'noQuote' ? ` ${r.scope}` : r?.kind === 'error' ? ` ${r.code}` : ''}`}: ${h.mint} ${symbol} listed ${dollars(h.listedValueUsd!)} sellable ${sellable ? dollars(sellable) : '-'} raw ${h.raw}`);
      }
      out[id] = valued.map((h) => ({ mint: h.mint, raw: String(h.raw), listed: h.listedValueUsd?.toFixed() ?? null, old: h.oldValueUsd?.toFixed() ?? null, sellable: money(h)?.toFixed() ?? null, kind: results.get(h.mint)?.kind }));
    }
    writeFileSync(new URL('../../.raw-capture/r22-quoted.json', import.meta.url), JSON.stringify({ sol: sol.usd.toFixed(), out }));
    note(`calls: Jupiter ${calls('jupiter:r22')} of 60, CoinGecko ${calls('coingecko:r22')} of 10, Helius ${calls('helius:r22')} of 5`);
    expect(calls('jupiter:r22')).toBeLessThanOrEqual(60);
  });
});
