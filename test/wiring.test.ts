// R-N3, carry-over b: the production wiring supplies everything the routes need, the listings index included, so the listings route
// cannot sit at "not ready" because the wiring forgot it. The wiring is the real function; only the transports are the tests'.
import { describe, expect, it } from 'vitest';

import { parseServerEnv } from '@server/env';
import { createApiRoutes } from '@server/api/routes';
import { wireApi } from '@server/api/server-routes';

import { jsonOf, request } from './support/api';
import { fixtureStep, testIo } from './support/upstream';

const KEYS = { COINGECKO_API_KEY: 'test-cg-key-not-real', HELIUS_API_KEY: 'test-helius-key-not-real', JUPITER_API_KEY: 'test-jup-key-not-real' };
const ask = { tokens: [{ mint: 'BBHxdVbZTKUWTBqQErdv1tSDdUnYcQX5uoH7KvnDto5x', symbol: 'ORCA', name: 'Orca' }] };

function wired(env: Record<string, string> = {}) {
  const t = testIo((call) => (call.url.includes('/coins/list') ? fixtureStep('coingecko', 'coins-list-solana') : { status: 500, body: {} }));
  const deps = wireApi(parseServerEnv({ ...KEYS, ...env }), (_transport, log) => ({ ...t.io, log }), t.io.clock, () => undefined);
  return { t, deps, routes: createApiRoutes(deps) };
}

describe('the production wiring', () => {
  it('supplies the listings index, and the route answers from it once it has loaded, with no help from the test', async () => {
    const { deps, routes, t } = wired();
    expect(deps.listings).toBeDefined();
    expect((await jsonOf(await routes.listings(request('POST', '/api/cg/listings', ask)))).result).toEqual({ ready: false, results: [] });
    let answer: { ready?: boolean; results?: unknown[] } = {};
    for (let i = 0; i < 2000 && !answer.ready; i += 1) {
      await new Promise((r) => setTimeout(r, 5));
      answer = (await jsonOf(await routes.listings(request('POST', '/api/cg/listings', ask)))).result as typeof answer;
    }
    expect(answer.ready).toBe(true);
    expect(answer.results).toEqual([expect.objectContaining({ other: expect.objectContaining({ id: 'orca', symbol: 'orca' }) })]);
    expect(t.calls.filter((c) => c.url.includes('/coins/list'))).toHaveLength(1);
  });

  it('the override reaches the listings route too: CoinGecko unavailable, nothing sent', async () => {
    const { routes, t } = wired({ COINGECKO_FORCE_UNAVAILABLE: 'true' });
    expect((await jsonOf(await routes.listings(request('POST', '/api/cg/listings', ask)))).error?.code).toBe('coingecko_unavailable');
    expect(t.calls).toHaveLength(0);
  });
});
