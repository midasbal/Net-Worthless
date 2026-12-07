// R3.1 live (test:live): the market record of five tokens of 4mAeCB through the browser client, our routes and the CoinGecko client:
// its largest old-price holding (a look-alike "ORCA"), its three largest gap rows, and a long-lived listed token (GOFX). At most 28
// CoinGecko calls (two of the task's 30 went to the pool-list comparison). Nothing else is called; nothing is sent. The raw answers
// are kept beside the research probes for the hand checks; notes go to .raw-capture/r31-notes.txt. Needs COINGECKO_API_KEY.
//   node --env-file=/root/long-tail/.env ./node_modules/vitest/vitest.mjs run --config vitest.live.config.mts r31
import { appendFileSync, writeFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { createMarketRecords } from '@client/market-record';
import { createLimiter } from '@server/api/framework';
import { createApiRoutes } from '@server/api/routes';
import { createCoinGeckoClient } from '@server/clients/coingecko';
import { createHeliusClient } from '@server/clients/helius';
import { createJupiterBuildClient } from '@server/clients/jupiter-build';
import { createHealthBoard } from '@server/health';
import { createServerIo } from '@server/io';

import { callCounts, spend } from '../../scripts/lib/fixture-io.mjs';
import { pricedWallets } from '../support/recorded-wallets';

const note = (line: string) => appendFileSync(new URL('../../.raw-capture/r31-notes.txt', import.meta.url), `${line}\n`);
const clock = { now: () => Date.now() };
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const TOKENS = [['ORCA look-alike', 'BBHxdV'], ['EPCT', 'CvB1zt'], ['sHYUSD', 'HnnGv3'], ['UST', '9vMJfx'], ['GOFX', 'GFX1Zj']] as const;

describe('R3.1 live: market records', { timeout: 250_000 }, () => {
  it('reads each, within the calls left', async () => {
    const io = createServerIo('direct', () => undefined);
    const raw: { path: string; query: string; status: number; body: unknown }[] = [];
    const routes = createApiRoutes({
      clock,
      limiter: createLimiter(clock),
      log: () => undefined,
      helius: createHeliusClient({ apiKey: 'not-used-in-r31', io }),
      coingecko: createCoinGeckoClient({
        apiKey: process.env['COINGECKO_API_KEY'] ?? '',
        io: {
          ...io,
          fetch: async (input: string | URL, init?: RequestInit) => {
            spend('coingecko:r31');
            const response = await io.fetch(input, init);
            const url = new URL(String(input));
            raw.push({ path: url.pathname, query: url.search, status: response.status, body: (await response.clone().json()) as unknown });
            return response;
          },
        },
      }),
      jupiterBuild: createJupiterBuildClient({ apiKey: 'not-used-in-r31', io: createServerIo('framework', () => undefined) }),
      board: createHealthBoard(),
    });
    const records = createMarketRecords({
      fetch: (input, init) => {
        const request = new Request(`https://app.test${String(input)}`, init);
        return String(input).startsWith('/api/cg/token-pools') ? routes.tokenPools(request) : routes.poolOhlcv(request);
      },
      clock,
      sleep,
      random: Math.random,
      sessionBudget: 28,
    });

    const { wallets } = await pricedWallets();
    const day = (s: number | undefined | null) => (s === undefined || s === null ? '-' : new Date(s * 1000).toISOString().slice(0, 10));
    for (const [name, prefix] of TOKENS) {
      const holding = wallets.many.valued.find((h) => h.mint.startsWith(prefix))!;
      const started = performance.now();
      const r = await records.record(holding.mint, 'full');
      const took = Math.round(performance.now() - started);
      if (r.state !== 'read') {
        note(`${name} ${holding.mint}: ${r.state}, ${r.calls} calls`);
        continue;
      }
      const f = r.facts;
      note(`${name} ${holding.mint}: pools ${r.pools.checked} of ${r.pools.listed}${r.pools.more ? '+' : ''}, pages ${r.pages.join('+')}, ${r.calls} calls, ${took} ms${r.limitReached ? ', LIMIT REACHED' : ''}${f.partial ? ', PARTIAL' : ''}`);
      note(`  first ${day(f.firstTrade?.day)}${f.firstTrade?.orEarlier ? ' or earlier' : ''}; last ${day(f.lastTrade)}; last $10 day ${day(f.lastMeaningfulDay)}; ${f.tradingDays} days traded; last 30 days $${f.recent.volumeUsd.toFixed(2)} on ${f.recent.days} days`);
      note(`  peak ${f.peak ? `$${f.peak.closeUsd.toPrecision(4)} in the week to ${day(f.peak.to)}` : 'none'}; since: ${f.sincePeak ? `$${f.sincePeak.closeUsd.toPrecision(4)} on ${day(f.sincePeak.day)}, ${f.sincePeak.belowPercent.toFixed(1)} % under` : 'none'}`);
    }
    note(`CoinGecko calls ${(callCounts() as Record<string, number>)['coingecko:r31']} of 28`);
    writeFileSync(new URL('../../../ideation/probes/r31_records.json', import.meta.url), `${JSON.stringify(raw)}\n`);
    expect(raw.every((a) => a.status === 200 || a.status === 404)).toBe(true);
  });
});
