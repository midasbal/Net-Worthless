// R-N1, candidate D: SOL, wrapped SOL, USDC and USDT are listed at CoinGecko's reference price, never at a pool's (SPEC 4.2, FB-37).
import { describe, expect, it } from 'vitest';

import { createEnrichment } from '@client/enrichment';
import { classify } from '@core/classify';
import { REFERENCE_PRICE_IDS } from '@core/constants';
import { evidenceFor } from '@core/evidence';
import { createCoinGeckoStatus } from '@core/fallback';
import type { MarketReading } from '@core/market';
import { parseDecimal } from '@core/money';
import { SOL_MINT } from '@core/sellable';

import { jsonOf, makeApi, request } from './support/api';
import { addressFrom } from './support/token-bytes';
import { fixtureStep, type Step } from './support/upstream';

const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const USDT = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB';
const OTHER = addressFrom(77) as string;

/** The tokens route answers a pool-priced row for each mint asked (what CoinGecko's onchain endpoint says), the SOL route the reference. */
function wired(sol: () => Step) {
  const api = makeApi({
    coingecko: (_b, call) => {
      if (call.url.includes('/simple/price')) return sol();
      const mints = (call.url.split('/tokens/multi/')[1] ?? '').split('?')[0]!.split(',');
      const row = (mint: string) => ({ id: `solana_${mint}`, type: 'token', attributes: { address: mint, name: `N${mint.slice(0, 3)}`, symbol: mint === SOL_MINT ? 'SOL' : mint === USDC ? 'USDC' : 'XYZ', decimals: 6, image_url: null, price_usd: mint === SOL_MINT ? '59.024000944' : '0.5', total_reserve_in_usd: '1777783404.5559', volume_usd: { h24: '3934670.79' } }, relationships: { top_pools: { data: [] } } });
      return { status: 200, body: { data: mints.map(row), included: [] } };
    },
  });
  const asked: string[] = [];
  const fetch = (input: string | URL, init?: RequestInit) => {
    asked.push(String(input));
    const path = String(input);
    return path.endsWith('/api/cg/sol-price') ? api.routes.solPrice(new Request(`https://app.test${path}`, init)) : api.routes.tokens(new Request(`https://app.test${path}`, { ...init, headers: { 'content-type': 'application/json' } }));
  };
  const clock = { now: () => 1_800_000_000_000 };
  return { api, enrichment: createEnrichment({ fetch: fetch as never, clock, sleep: async () => {}, random: () => 0.5, status: createCoinGeckoStatus() }) };
}
const reference = () => fixtureStep('coingecko', 'simple-price-reference');

describe('what CoinGecko says in one request', () => {
  it('the SOL price route also gives the reference prices of USDC and USDT, by mint, and asks for all three ids', async () => {
    const { api } = wired(reference);
    const body = await jsonOf(await api.routes.solPrice(request('GET', '/api/cg/sol-price')));
    expect(body.result).toMatchObject({ value: '58.78', reference: { [SOL_MINT]: '58.78', [USDC]: '0.999727', [USDT]: '0.999614' } });
    expect(Object.keys(REFERENCE_PRICE_IDS)).toEqual([SOL_MINT, USDC, USDT]);
    expect(api.upstreamCalls[0]?.url).toContain('ids=solana%2Cusd-coin%2Ctether');
  });

  it('an answer without USDC or USDT, or with an unreadable one, still gives SOL, and no figure for them', async () => {
    for (const body of [{ solana: { usd: 58.78 } }, { solana: { usd: 58.78 }, 'usd-coin': { usd: 'x' }, tether: { usd: -1 } }]) {
      const { api } = wired(() => ({ status: 200, body }));
      const got = (await jsonOf(await api.routes.solPrice(request('GET', '/api/cg/sol-price')))).result as { value: string; reference: Record<string, string> };
      expect([got.value, Object.keys(got.reference)]).toEqual(['58.78', [SOL_MINT]]);
    }
  });
});

describe('the four assets are listed at the reference price', () => {
  it('SOL (wrapped), USDC and USDT: the reference price, current, labelled, with the pool\'s facts gone; another token keeps its pool\'s price', async () => {
    const { enrichment } = wired(reference);
    const { readings } = await enrichment.read([SOL_MINT, USDC, USDT, OTHER]);
    for (const [mint, usd] of [[SOL_MINT, '58.78'], [USDC, '0.999727'], [USDT, '0.999614']] as const) {
      const r = readings.get(mint) as Extract<MarketReading, { marketData: 'read' }>;
      expect([mint, r.price?.usd.toFixed(), r.price?.status, r.price?.source, r.token.topPools, r.token.volume24hUsd, r.token.totalReserveUsd]).toEqual([mint, usd, 'current', 'reference', [], null, null]);
    }
    const other = readings.get(OTHER) as Extract<MarketReading, { marketData: 'read' }>;
    expect([other.price?.usd.toFixed(), other.price?.source]).toEqual(['0.5', undefined]);
  });

  it('wrapped SOL is not listed at the pool\'s 59.02 any more, and its evidence line says whose price it is', async () => {
    const { enrichment } = wired(reference);
    const { readings } = await enrichment.read([SOL_MINT]);
    const account = { address: addressFrom(1), mint: SOL_MINT, amount: 1_000_000_000n, decimals: 9, display: null, frozen: false, isNative: true, lamports: 1_002_039_280n, mintExtensions: [], accountExtensions: [], flags: [], condition: { kind: 'holding' } } as never;
    const holding = classify([account], readings, new Map()).holdings[0]!;
    expect(holding.listedValueUsd?.toFixed()).toBe('58.78');
    expect(evidenceFor({ holding, solUsd: parseDecimal('58.78'), info: undefined, nowMs: 0 }).line.map((f) => f.text)).toContain("CoinGecko's reference price");
  });

  it('with no reference price read, the mint has no listed value: the pool\'s figure never stands in', async () => {
    const { enrichment } = wired(() => ({ status: 503, body: {} }));
    const { readings } = await enrichment.read([USDC, OTHER]);
    expect([readings.get(USDC)?.marketData, (readings.get(OTHER) as { price: { usd: { toFixed(): string } } }).price.usd.toFixed()]).toEqual(['unchecked', '0.5']);
  });

  it('a failed refresh keeps the last reference prices; in fallback none of it is handed out', async () => {
    const down = { now: false };
    const { enrichment } = wired(() => (down.now ? { status: 503, body: {} } : reference()));
    await enrichment.read([USDC]);
    down.now = true;
    const t = (await enrichment.read([USDC])).readings.get(USDC) as Extract<MarketReading, { marketData: 'read' }>;
    expect(t.price?.usd.toFixed()).toBe('0.999727');
    enrichment.status.failed('coingecko_unavailable');
    expect(await enrichment.solPrice()).toBeNull();
  });
});
