// R3.4 live (test:live): the burn gate over 4mAeCB's candidates. The accounts are the recorded reading (no Helius); pricing, quotes
// and pools are fresh, through our routes, the CoinGecko client and the browser clients. At most 20 CoinGecko calls and 20 keyless
// Jupiter quotes. Nothing is built, signed or sent. The raw CoinGecko answers are kept beside the research probes for the hand
// checks; notes go to .raw-capture/r34-notes.txt. Needs COINGECKO_API_KEY.
//   node --env-file=/root/long-tail/.env ./node_modules/vitest/vitest.mjs run --config vitest.live.config.mts r34
import { appendFileSync, writeFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { createBurnCheck } from '@client/burn-check';
import { createEnrichment } from '@client/enrichment';
import { createJupiterOrderClient } from '@client/jupiter-order';
import { createMarketRecords } from '@client/market-record';
import { createQuoteScheduler } from '@client/quote-scheduler';
import type { Mint } from '@core/address';
import { accountReasons } from '@core/gate/evaluator';
import { createLimiter } from '@server/api/framework';
import { createApiRoutes } from '@server/api/routes';
import { createCoinGeckoClient } from '@server/clients/coingecko';
import { createHeliusClient } from '@server/clients/helius';
import { createJupiterBuildClient } from '@server/clients/jupiter-build';
import { createHealthBoard } from '@server/health';
import { createServerIo } from '@server/io';

import { callCounts, spend } from '../../scripts/lib/fixture-io.mjs';
import { pricedWallets } from '../support/recorded-wallets';

const note = (line: string) => appendFileSync(new URL('../../.raw-capture/r34-notes.txt', import.meta.url), `${line}\n`);
const clock = { now: () => Date.now() };
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
// The research tokens this wallet holds (the ones most likely to have no market), the look-alike "ORCA" among them.
const RESEARCH = ['BBHxdV', '8oNKiU', 'LDTqtA', '3wCoTb', 'CvB1zt', 'VRTvcv', 'KDrieg', 'J1wnHd', 'GFX1Zj'];
const day = (s: number | null | undefined) => (s === null || s === undefined ? '-' : new Date(s * 1000).toISOString().slice(0, 10));

describe('R3.4 live: the burn gate over 4mAeCB', { timeout: 280_000 }, () => {
  it('judges the candidates', async () => {
    const { wallets } = await pricedWallets();
    const { reading, valued } = wallets.many;
    const burnable = valued.filter((h) => accountReasons(h, reading.ownerKind).length === 0);
    const research = RESEARCH.map((p) => burnable.find((h) => h.mint.startsWith(p))).flatMap((h) => (h ? [h] : []));
    const unlisted = burnable.filter((h) => h.marketData === 'unlisted').slice(0, 18 - research.length);
    const candidates = [...research, ...unlisted].map((h) => h.mint);
    note(`${new Date().toISOString()} holdings ${valued.length}, burnable by their accounts ${burnable.length} (unlisted ${burnable.filter((h) => h.marketData === 'unlisted').length}); candidates judged ${candidates.length} (${research.length} research, ${unlisted.length} unlisted)`);

    const io = createServerIo('direct', () => undefined);
    const raw: { path: string; query: string; status: number; body: unknown }[] = [];
    const routes = createApiRoutes({
      clock,
      limiter: createLimiter(clock),
      log: () => undefined,
      helius: createHeliusClient({ apiKey: 'not-used-in-r34', io }),
      coingecko: createCoinGeckoClient({
        apiKey: process.env['COINGECKO_API_KEY'] ?? '',
        io: {
          ...io,
          fetch: async (input: string | URL, init?: RequestInit) => {
            spend('coingecko:r34');
            const response = await io.fetch(input, init);
            const url = new URL(String(input));
            raw.push({ path: url.pathname, query: url.search, status: response.status, body: (await response.clone().json()) as unknown });
            return response;
          },
        },
      }),
      jupiterBuild: createJupiterBuildClient({ apiKey: 'not-used-in-r34', io: createServerIo('framework', () => undefined) }),
      board: createHealthBoard(),
    });
    const call = (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(`https://app.test${String(input)}`, { ...init, ...(init?.method === 'POST' ? { headers: { 'content-type': 'application/json' } } : {}) });
      if (String(input).startsWith('/api/cg/token-pools')) return routes.tokenPools(request);
      return String(input).startsWith('/api/cg/pool-ohlcv') ? routes.poolOhlcv(request) : routes.tokens(request);
    };
    const enrichment = createEnrichment({ fetch: call, clock, sleep, random: Math.random });
    const records = createMarketRecords({ fetch: call, clock, sleep, random: Math.random });
    const jupiter = createJupiterOrderClient({ io: { fetch: (input, init) => (spend('jupiter:r34'), fetch(input, init)), clock, sleep, random: Math.random, log: () => undefined } });
    const check = createBurnCheck({
      wallet: async () => ({ accounts: reading.accounts, ownerKind: reading.ownerKind, readAt: Date.now() }),
      market: async (mints) => (await enrichment.read(mints)).readings,
      quotes: createQuoteScheduler({ order: jupiter.order, clock, sleep }),
      records: (mint) => records.record(mint, 'recent'),
      clock,
    });

    const started = Date.now();
    const verdicts = await check.check(candidates as Mint[]);
    const used = callCounts() as Record<string, number>;
    note(`judged in ${Date.now() - started} ms; CoinGecko ${used['coingecko:r34']} of 20, Jupiter ${used['jupiter:r34']} of 20`);
    const byReason: Record<string, number> = {};
    for (const mint of candidates) {
      const v = verdicts.get(mint as Mint)!;
      const name = v.consent.symbol ?? 'unlisted';
      const e = v.evidence;
      const detail = `signal ${e.signal ?? '-'}; pools ${e.pools ? `${e.pools.checked}/${e.pools.listed}` : '-'}; last trade ${day(e.lastTrade)}; last $10 day ${day(e.lastMeaningfulDay)}; stamp ${day(e.stamp)}; value ${v.consent.valueUsd ? `$${v.consent.valueUsd.toFixed(2)}` : 'unknown'}; typed ${v.consent.typed}`;
      if (v.kind === 'keep') for (const r of v.reasons.filter((x) => !(x === 'record-not-read' && v.reasons.length > 1))) byReason[r] = (byReason[r] ?? 0) + 1;
      note(`${v.kind === 'eligible' ? 'APPROVED' : `keep [${v.reasons.join(', ')}]`} ${name} ${mint}: ${detail}`);
    }
    note(`approved ${[...verdicts.values()].filter((v) => v.kind === 'eligible').length} of ${verdicts.size}; kept by reason ${JSON.stringify(byReason)}`);
    writeFileSync(new URL('../../../ideation/probes/r34_gate.json', import.meta.url), `${JSON.stringify(raw)}\n`);
    expect(verdicts.size).toBe(candidates.length);
  });
});
