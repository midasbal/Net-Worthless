// R3.2 live (test:live), carry-over b: does CoinGecko still list billions of reserve for the look-alike ORCA's only pool, while the
// pricing answer gives the token about $2? Two CoinGecko calls through our routes; then, to test why, the pool's own token
// accounts are read from the chain with the product's wallet reader (three Helius calls). Needs COINGECKO_API_KEY and
// HELIUS_API_KEY (read by name). Nothing is sent. The raw CoinGecko answers go beside the research probes, without any key.
//   node --env-file=/root/long-tail/.env ./node_modules/vitest/vitest.mjs run --config vitest.live.config.mts r32
import { appendFileSync, writeFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { createRpcCall, readWallet } from '@client/account-reader';
import { fromBaseUnits } from '@core/money';
import { createLimiter } from '@server/api/framework';
import { createApiRoutes } from '@server/api/routes';
import { createCoinGeckoClient } from '@server/clients/coingecko';
import { createHeliusClient } from '@server/clients/helius';
import { createJupiterBuildClient } from '@server/clients/jupiter-build';
import { createHealthBoard } from '@server/health';
import { createServerIo } from '@server/io';

import { spend } from '../../scripts/lib/fixture-io.mjs';

const note = (line: string) => appendFileSync(new URL('../../.raw-capture/r32-notes.txt', import.meta.url), `${line}\n`);
const clock = { now: () => Date.now() };
const FAKE = 'BBHxdVbZTKUWTBqQErdv1tSDdUnYcQX5uoH7KvnDto5x';

interface Attributes {
  address: string;
  name: string;
  reserve_in_usd: string | null;
  total_reserve_in_usd?: string | null;
  price_usd?: string | null;
  base_token_price_usd?: string | null;
}

describe('R3.2 live: the look-alike ORCA pool reserve', { timeout: 100_000 }, () => {
  it('asks CoinGecko twice and reads the pool from the chain', async () => {
    const io = createServerIo('direct', () => undefined);
    const raw: { path: string; query: string; body: unknown }[] = [];
    const routes = createApiRoutes({
      clock,
      limiter: createLimiter(clock),
      log: () => undefined,
      helius: createHeliusClient({ apiKey: process.env['HELIUS_API_KEY'] ?? '', io: { ...io, fetch: (input: string | URL, init?: RequestInit) => (spend('helius:r32'), io.fetch(input, init)) } }),
      coingecko: createCoinGeckoClient({
        apiKey: process.env['COINGECKO_API_KEY'] ?? '',
        io: {
          ...io,
          fetch: async (input: string | URL, init?: RequestInit) => {
            spend('coingecko:r32');
            const response = await io.fetch(input, init);
            const url = new URL(String(input));
            raw.push({ path: url.pathname, query: url.search, body: (await response.clone().json()) as unknown });
            return response;
          },
        },
      }),
      jupiterBuild: createJupiterBuildClient({ apiKey: 'not-used-in-r32', io: createServerIo('framework', () => undefined) }),
      board: createHealthBoard(),
    });

    expect((await routes.tokenPools(new Request(`https://app.test/api/cg/token-pools?mint=${FAKE}`))).status).toBe(200);
    expect((await routes.tokens(new Request('https://app.test/api/cg/tokens', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mints: [FAKE], inactiveSource: true }) }))).status).toBe(200);
    const pools = (raw[0]!.body as { data: { attributes: Attributes }[] }).data.map((p) => p.attributes);
    const priced = raw[1]!.body as { data: { attributes: Attributes }[]; included: { attributes: Attributes }[] };
    note(`${new Date().toISOString()} pool list: ${pools.length} pool(s); ${pools.map((p) => `${p.address} "${p.name}" reserve_in_usd ${p.reserve_in_usd}`).join('; ')}`);
    note(`tokens/multi: price_usd ${priced.data[0]!.attributes.price_usd} total_reserve_in_usd ${priced.data[0]!.attributes.total_reserve_in_usd}; included top pool ${priced.included[0]!.attributes.address} reserve_in_usd ${priced.included[0]!.attributes.reserve_in_usd}`);

    const rpc = createRpcCall({ fetch: (_url, init) => routes.rpc(new Request('https://app.test/api/rpc', init)), origin: '' });
    const reading = await readWallet(pools[0]!.address as never, { rpc, clock, pause: async () => {} });
    note(`chain: ${reading.accounts.length} token account(s) owned by the pool (owner kind ${reading.ownerKind})`);
    for (const a of reading.accounts) note(`  mint ${a.mint} holds ${a.amount !== null && a.decimals !== null ? fromBaseUnits(a.amount, a.decimals).toFixed() : 'unreadable'}`);
    writeFileSync(new URL('../../../ideation/probes/r32_orca_reserve.json', import.meta.url), `${JSON.stringify({ at: new Date().toISOString(), coingecko: raw, vaults: reading.accounts.map((a) => ({ account: a.address, mint: a.mint, raw: String(a.amount), decimals: a.decimals })) }, null, 1)}\n`);
  });
});
