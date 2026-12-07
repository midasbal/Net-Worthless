// R3.3 live (test:live), carry-over b: one tokens/multi answer with each price pool split into its two sides, through our route and
// the CoinGecko client as the app now asks for it. Two calls (three of the task's six went to the measurement): the first run
// asked only the eight measured tokens (the replay helper had stopped matching and left the wallets unpriced); the second asks
// the held tokens of the three example wallets. Needs COINGECKO_API_KEY.
//   node --env-file=/root/long-tail/.env ./node_modules/vitest/vitest.mjs run --config vitest.live.config.mts r33
import { appendFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { createLimiter } from '@server/api/framework';
import { createApiRoutes } from '@server/api/routes';
import { createCoinGeckoClient } from '@server/clients/coingecko';
import { createHeliusClient } from '@server/clients/helius';
import { createJupiterBuildClient } from '@server/clients/jupiter-build';
import { createHealthBoard } from '@server/health';
import { createServerIo } from '@server/io';

import { capture, pickHeaders, responseBlock, spend } from '../../scripts/lib/fixture-io.mjs';
import { pricedWallets } from '../support/recorded-wallets';

const note = (line: string) => appendFileSync(new URL('../../.raw-capture/r33-notes.txt', import.meta.url), `${line}\n`);
const clock = { now: () => Date.now() };
const EIGHT = ['BBHxdV', 'CvB1zt', 'VRTvcv', 'GFX1Zj', 'LDTqtA', 'KDrieg', '8oNKiU', '3wCoTb'];

describe('R3.3 live: price pools split into their sides', { timeout: 60_000 }, () => {
  it('records one answer as the app now asks for it', async () => {
    const { wallets } = await pricedWallets();
    const priced = (id: 'tidy' | 't22' | 'many') => wallets[id].valued.filter((h) => h.listedValueUsd || h.oldValueUsd).sort((a, b) => (b.listedValueUsd ?? b.oldValueUsd)!.cmp((a.listedValueUsd ?? a.oldValueUsd)!));
    const many = priced('many');
    const covered = (mint: string) => EIGHT.some((p) => mint.startsWith(p));
    const mints = [...new Set([...priced('t22'), ...priced('tidy'), ...many].map((h) => h.mint))].filter((m) => !covered(m)).slice(0, 50);
    expect(mints.length).toBe(50);

    const io = createServerIo('direct', () => undefined);
    const routes = createApiRoutes({
      clock,
      limiter: createLimiter(clock),
      log: () => undefined,
      helius: createHeliusClient({ apiKey: 'not-used-in-r33', io }),
      coingecko: createCoinGeckoClient({
        apiKey: process.env['COINGECKO_API_KEY'] ?? '',
        io: {
          ...io,
          fetch: async (input: string | URL, init?: RequestInit) => {
            spend('coingecko:r33');
            const response = await io.fetch(input, init);
            const url = new URL(String(input));
            capture('coingecko', 'r33-composition-wallets', { origin: url.origin, method: 'GET', path: url.pathname, query: Object.fromEntries(url.searchParams), script: 'test/live/r33.live.test.ts', response: responseBlock(response.status, pickHeaders(response.headers), await response.clone().text()) });
            return response;
          },
        },
      }),
      jupiterBuild: createJupiterBuildClient({ apiKey: 'not-used-in-r33', io: createServerIo('framework', () => undefined) }),
      board: createHealthBoard(),
    });
    const response = await routes.tokens(new Request('https://app.test/api/cg/tokens', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mints, inactiveSource: true }) }));
    const { result } = (await response.json()) as { result: { read: { mint: string; symbol: string; totalReserveUsd: string | null; topPools: { reserveUsd: string | null; otherSideUsd: string | null }[] }[] } };
    note(`${new Date().toISOString()} asked ${mints.length}, read ${result.read.length}, with a split ${result.read.filter((t) => t.topPools[0]?.otherSideUsd !== null && t.topPools[0]).length}`);
    for (const t of result.read.filter((x) => ['XsDoVf', 'HnnGv3', 'EPjFWd', 'J1toso'].some((p) => x.mint.startsWith(p)))) note(`  ${t.symbol} total ${t.totalReserveUsd} pool ${t.topPools[0]?.reserveUsd} other side ${t.topPools[0]?.otherSideUsd}`);
    expect(response.status).toBe(200);
  });
});
