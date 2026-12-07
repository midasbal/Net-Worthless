// R2.5 live (test:live): token information for real gap rows, through our route, the CoinGecko client and the browser client; and
// one token CoinGecko does not list. The same mints are then asked again: nothing more may go out. At most six CoinGecko calls.
// Each answer is recorded as a fixture (r25-info-*). Needs COINGECKO_API_KEY (read by name). Nothing else is called.
//   node --env-file=/root/long-tail/.env ./node_modules/vitest/vitest.mjs run --config vitest.live.config.mts r25
import { appendFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { createEnrichment } from '@client/enrichment';
import { infoTargets, type InfoReading } from '@core/token-info';
import { createLimiter } from '@server/api/framework';
import { createApiRoutes } from '@server/api/routes';
import { createCoinGeckoClient } from '@server/clients/coingecko';
import { createHeliusClient } from '@server/clients/helius';
import { createJupiterBuildClient } from '@server/clients/jupiter-build';
import { createHealthBoard } from '@server/health';
import { createServerIo } from '@server/io';

import { callCounts, capture, pickHeaders, responseBlock, spend } from '../../scripts/lib/fixture-io.mjs';
import { finishedValuation, pricedWallets } from '../support/recorded-wallets';

const note = (line: string) => appendFileSync(new URL('../../.raw-capture/r25-notes.txt', import.meta.url), `${line}\n`);
const clock = { now: () => Date.now() };
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const UNLISTED = 'HkYhgs4mjTS4GwedGgeXwgcqNeuWceiMuVgPYA2ZZGwN';

describe('R2.5 live: token information for gap rows', { timeout: 100_000 }, () => {
  it('answers each mint once, and says when CoinGecko has nothing', async () => {
    const { at, wallets } = await pricedWallets();
    const targets = Object.fromEntries((['many', 't22', 'tidy'] as const).map((id) => [id, infoTargets(finishedValuation(wallets[id], id, at))]));
    for (const [id, mints] of Object.entries(targets)) note(`${id} targets (${mints.length}): ${mints.map((m) => m.slice(0, 6)).join(' ')}`);
    const asked = [...targets['many']!.slice(0, 3), targets['t22']![0]!, targets['tidy']![0]!, UNLISTED];

    const io = createServerIo('direct', () => undefined);
    let upstream = 0;
    const routes = createApiRoutes({
      clock,
      limiter: createLimiter(clock),
      log: () => undefined,
      helius: createHeliusClient({ apiKey: 'not-used-in-r25', io }),
      coingecko: createCoinGeckoClient({
        apiKey: process.env['COINGECKO_API_KEY'] ?? '',
        io: {
          ...io,
          fetch: async (input: string | URL, init?: RequestInit) => {
            spend('coingecko:r25');
            upstream += 1;
            const response = await io.fetch(input, init);
            const text = await response.clone().text();
            const url = new URL(String(input));
            const mint = url.pathname.split('/').at(-2)!;
            capture('coingecko', `r25-info-${mint.slice(0, 6).toLowerCase()}`, { origin: url.origin, method: 'GET', path: url.pathname, query: {}, script: 'test/live/r25.live.test.ts', response: responseBlock(response.status, pickHeaders(response.headers), text) });
            note(`  HTTP ${response.status} ${mint.slice(0, 6)}${response.ok ? '' : ` ${text.slice(0, 120)}`}`);
            return response;
          },
        },
      }),
      jupiterBuild: createJupiterBuildClient({ apiKey: 'not-used-in-r25', io: createServerIo('framework', () => undefined) }),
      board: createHealthBoard(),
    });
    const enrichment = createEnrichment({ fetch: (input, init) => routes.tokenInfo(new Request(`https://app.test${String(input)}`, init)), clock, sleep, random: Math.random });

    const started = performance.now();
    const { readings } = await enrichment.info(asked);
    note(`${asked.length} mints in ${Math.round(performance.now() - started)} ms, ${upstream} CoinGecko calls`);
    const show = (r: InfoReading) => (r.state === 'read' ? `score ${r.facts.gtScore?.toFixed(1)} holders ${r.facts.holderCount} top10 ${r.facts.top10SharePercent?.toFixed()} mintAuthority ${r.facts.mintAuthority} freezeAuthority ${r.facts.freezeAuthority}` : r.state);
    for (const mint of asked) note(`${mint} ${show(readings.get(mint)!)}`);
    const before = upstream;
    const again = await enrichment.info(asked);
    note(`asked again: ${upstream - before} further calls; used ${(callCounts() as Record<string, number>)['coingecko:r25']} of 6`);
    expect(upstream - before).toBe(0);
    expect([...again.readings.values()].every((r) => r.state !== 'unchecked')).toBe(true);
  });
});
