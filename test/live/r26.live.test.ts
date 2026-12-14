// R2.6 live (test:live), carry-over b: does CoinGecko still report no authorities for CRM while its mint has them? One CoinGecko
// token-info call through our route and clients, one chain read of the mint, and the line the app would show. The raw answers are
// recorded (r26-*) and copied, without any key, beside the research probes as the evidence of a feedback entry.
// Needs COINGECKO_API_KEY and HELIUS_API_KEY (read by name). Nothing is sent. Notes go to .raw-capture/r26-notes.txt.
//   node --env-file=/root/long-tail/.env ./node_modules/vitest/vitest.mjs run --config vitest.live.config.mts r26
import { appendFileSync, writeFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { createRpcCall } from '@client/account-reader';
import { createEnrichment } from '@client/enrichment';
import { authorityFact, renderFact } from '@core/evidence';
import { fromBase64 } from '@core/solana';
import { decodeMintData } from '@core/solana/token-data';
import { createLimiter } from '@server/api/framework';
import { createApiRoutes } from '@server/api/routes';
import { createCoinGeckoClient } from '@server/clients/coingecko';
import { createHeliusClient } from '@server/clients/helius';
import { createJupiterBuildClient } from '@server/clients/jupiter-build';
import { createHealthBoard } from '@server/health';
import { createServerIo } from '@server/io';

import { capture, pickHeaders, responseBlock, spend } from '../../scripts/lib/fixture-io.mjs';
import { COINGECKO_API } from '@server/upstream-origins';

const note = (line: string) => appendFileSync(new URL('../../.raw-capture/r26-notes.txt', import.meta.url), `${line}\n`);
const clock = { now: () => Date.now() };
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const CRM = 'CRMaDAzKCWYbhUfsKYA8448vaA1qUzCETd7gNBDzQ1ks';

describe('R2.6 live: CRM authorities, CoinGecko against the chain', { timeout: 60_000 }, () => {
  it('asks both again', async () => {
    const io = createServerIo('direct', () => undefined);
    const raw: Record<string, unknown> = { mint: CRM, at: new Date().toISOString() };
    const recording = (upstream: 'coingecko' | 'helius', name: string) => async (input: string | URL, init?: RequestInit) => {
      spend(`${upstream}:r26`);
      const response = await io.fetch(input, init);
      const text = await response.clone().text();
      const url = new URL(String(input));
      const helius = upstream === 'helius';
      raw[upstream] = JSON.parse(text) as unknown;
      capture(upstream, name, {
        origin: url.origin,
        method: init?.method ?? 'GET',
        path: helius ? '/' : url.pathname,
        query: {},
        ...(helius ? { requestBody: JSON.parse(String(init?.body)) as unknown } : {}),
        script: 'test/live/r26.live.test.ts',
        response: responseBlock(response.status, pickHeaders(response.headers), text),
      });
      return response;
    };
    const routes = createApiRoutes({
      clock,
      limiter: createLimiter(clock),
      log: () => undefined,
      helius: createHeliusClient({ apiKey: process.env['HELIUS_API_KEY'] ?? '', io: { ...io, fetch: recording('helius', 'r26-mint-crm') } }),
      coingecko: createCoinGeckoClient({ apiKey: process.env['COINGECKO_API_KEY'] ?? '', io: { ...io, fetch: recording('coingecko', 'r26-crm-recheck') } }),
      jupiterBuild: createJupiterBuildClient({ apiKey: 'not-used-in-r26', io: createServerIo('framework', () => undefined) }),
      board: createHealthBoard(),
    });

    const enrichment = createEnrichment({ fetch: (input, init) => routes.tokenInfo(new Request(`https://app.test${String(input)}`, init)), clock, sleep, random: Math.random });
    const reading = (await enrichment.info([CRM])).readings.get(CRM)!;
    const rpc = createRpcCall({ fetch: (_url, init) => routes.rpc(new Request('https://app.test/api/rpc', init)), origin: '' });
    const answer = (await rpc({ method: 'getMultipleAccounts', addresses: [CRM] })) as { context: { slot: number }; value: { owner: string; data: [string, string] }[] };
    const account = answer.value[0]!;
    const decoded = decodeMintData(fromBase64(account.data[0]), account.owner.startsWith('Tokenz') ? 'token-2022' : 'token');
    if (reading.state !== 'read' || !decoded.ok) throw new Error(`no answer: CoinGecko ${reading.state}, mint ${decoded.ok}`);

    const chain = { mint: decoded.value.mintAuthority !== null, freeze: decoded.value.freezeAuthority !== null };
    const attributes = (raw['coingecko'] as { data: { attributes: Record<string, unknown> } }).data.attributes;
    note(`${raw['at']} CoinGecko raw mint_authority ${JSON.stringify(attributes['mint_authority'])} freeze_authority ${JSON.stringify(attributes['freeze_authority'])} holders.last_updated ${JSON.stringify((attributes['holders'] as { last_updated?: string } | null)?.last_updated)}`);
    note(`chain (slot ${answer.context.slot}) mint authority ${chain.mint ? 'set' : 'none'}, freeze authority ${chain.freeze ? 'set' : 'none'}`);
    note(renderFact(authorityFact('mint', chain.mint, reading.facts.mintAuthority)).text);
    note(renderFact(authorityFact('freeze', chain.freeze, reading.facts.freezeAuthority)).text);
    writeFileSync(new URL('../../../ideation/probes/r26_crm_recheck.json', import.meta.url), `${JSON.stringify({ ...raw, origins: { coingecko: COINGECKO_API.origin } }, null, 1)}\n`);
    expect(reading.state).toBe('read');
  });
});
