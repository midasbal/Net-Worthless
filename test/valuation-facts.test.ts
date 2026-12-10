// R-N1, candidates A and 1: Jupiter's own valuation of the amount (a fact beside a gap, never a total), the SOL cross-check, and
// the pool whose other side is another token. Recorded answers and test inputs only.
import { describe, expect, it } from 'vitest';

import { createJupiterOrderClient } from '@client/jupiter-order';
import { aggregate, type AggregateInput } from '@core/aggregate';
import { classify } from '@core/classify';
import { WRAPPED_SOL_MINT } from '@core/constants';
import type { QuoteResult } from '@core/domain';
import { evidenceFor } from '@core/evidence';
import type { MarketReading, PoolFacts } from '@core/market';
import { parseDecimal } from '@core/money';
import { shareCard } from '@core/share-card';
import { tokensMultiSchemaFor } from '@server/clients/coingecko-schemas';

import { loadFixture } from './support/fixtures';
import { addressFrom } from './support/token-bytes';
import { testIo } from './support/upstream';

const d = parseDecimal;
const NOW = 1_800_000_000_000;
const MEW = 'MEW1gQWJ3nEXg2qgERiKu7FAFj79PHvQVREQUzScPP5';

// ---- the order client reads Jupiter's valuations -----------------------------------------------------------------------

describe("Jupiter's valuation, as the order client reads it", () => {
  const recorded = loadFixture('jupiter', 'order-quote-only-success').response.body as Record<string, unknown>;
  const ask = async (change: Record<string, unknown> = {}, outputMint: string = WRAPPED_SOL_MINT) => {
    const t = testIo([{ status: 200, body: { ...recorded, ...change } }]);
    return createJupiterOrderClient({ io: t.io }).order({ inputMint: MEW, outputMint, amount: 385_236_332n });
  };

  it('the recorded answer: the valuation of what is sold, and the SOL price its payment implies', async () => {
    const got = await ask();
    expect(got).toMatchObject({ kind: 'ok' });
    if (got.kind !== 'ok') return;
    expect(got.inputValueUsd?.toFixed()).toBe(String(recorded['inUsdValue']));
    expect(got.impliedSolUsd?.toFixed()).toMatch(/^62\.069/); // $1.0270777... over 0.016547337 SOL
  });

  it.each([
    ['absent', undefined],
    ['null', null],
    ['a string', '12.5'],
    ['zero (Jupiter answers zero for what it does not price)', 0],
    ['negative', -3],
    ['absurd', 1e300],
    ['an object', { usd: 1 }],
  ])('a valuation that is %s is no fact, and the quote is still a quote', async (_name, value) => {
    const got = await ask({ inUsdValue: value, outUsdValue: value });
    expect(got).toMatchObject({ kind: 'ok', inputValueUsd: null, impliedSolUsd: null });
  });

  it('the implied SOL price is read only where Jupiter paid in SOL', async () => {
    expect(await ask({}, 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')).toMatchObject({ impliedSolUsd: null });
  });
});

// ---- a wallet of test inputs -------------------------------------------------------------------------------------------

interface Held {
  n: number;
  /** Listed price of one token; one token is held (6 decimals). */
  price: string;
  quote: Partial<Extract<QuoteResult, { kind: 'ok' }>> & { sellableLamports: bigint };
  pool?: Partial<PoolFacts> | null;
}

function wallet(held: readonly Held[], over: Partial<AggregateInput> = {}): AggregateInput {
  const accounts = held.map((h) => ({ address: addressFrom(500 + h.n), mint: addressFrom(100 + h.n), amount: 1_000_000n, decimals: 6, display: null, frozen: false, isNative: false, lamports: 2_039_280n, mintExtensions: [], accountExtensions: [], flags: [], condition: { kind: 'holding' }, program: 'token', owner: addressFrom(9), delegate: null, delegatedAmount: null, closeAuthority: null, explanation: '', mintAuthorities: null }) as never);
  const readings = new Map<string, MarketReading>(
    held.map((h) => [
      addressFrom(100 + h.n),
      { marketData: 'read', fetchedAt: NOW, token: { name: 'N' as never, symbol: `T${h.n}` as never, imageUrl: null, decimals: 6, totalReserveUsd: d('1000'), volume24hUsd: d('5'), topPools: h.pool === null ? [] : [{ address: 'p', name: 'p' as never, createdAt: null, reserveUsd: null, volume24hUsd: null, money: null, ...h.pool }] }, price: { usd: d(h.price), status: 'current', lastTradeAt: NOW / 1000 - 600 } },
    ]),
  );
  const quotes = new Map<string, QuoteResult>(held.map((h) => [addressFrom(100 + h.n), { kind: 'ok', sellable: h.quote.sellableLamports as never, quotedOut: h.quote.sellableLamports as never, priceImpact: null, quotedAt: NOW as never, approximate: false, ...h.quote }] as never));
  return { reading: { accounts, pages: [] }, readings, quotes, solUsd: d('60'), coingeckoUnavailable: false, nowMs: NOW, ...over };
}
const line = (input: AggregateInput) => {
  const holding = classify(input.reading!.accounts, input.readings, input.quotes).holdings[0]!;
  return evidenceFor({ holding, solUsd: input.solUsd, info: undefined, nowMs: NOW }).line.map((f) => f.text);
};
const VALUE = 'Jupiter values this amount at $57.79';
// Listed $100; sells for 0.9 SOL ($54): a gap of 46%.
const gap = (extra: Partial<Held['quote']> = {}): Held => ({ n: 1, price: '100', quote: { sellableLamports: 900_000_000n, inputValueUsd: d('57.7875863'), ...extra } });

describe("Jupiter's valuation as a fact", () => {
  it('beside a gap it is one fact, with Jupiter as its source and the price impact after it', () => {
    expect(line(wallet([gap({ priceImpact: d('-0.0516') })]))).toContain(VALUE);
    const facts = evidenceFor({ holding: classify(wallet([gap()]).reading!.accounts, wallet([gap()]).readings, wallet([gap()]).quotes).holdings[0]!, solUsd: d('60'), info: undefined, nowMs: NOW }).line;
    expect(facts.find((f) => f.text === VALUE)).toMatchObject({ id: 'jupiter-value', source: 'jupiter' });
  });

  it('is not shown without a gap, without a valuation, or without a listed value', () => {
    // Sells within 3% of the listed value: the row owes no line.
    expect(line(wallet([{ n: 1, price: '100', quote: { sellableLamports: 1_660_000_000n, inputValueUsd: d('99') } }])).join('|')).not.toContain('values this amount');
    expect(line(wallet([gap({ inputValueUsd: null })])).join('|')).not.toContain('values this amount');
    expect(line(wallet([{ n: 1, price: '100', quote: { sellableLamports: 900_000_000n } }])).join('|')).not.toContain('values this amount');
    const old = wallet([gap()]);
    for (const reading of old.readings.values()) if (reading.marketData === 'read' && reading.price) (reading.price as { status: string }).status = 'old';
    expect(line(old).join('|')).not.toContain('values this amount');
  });

  it('is never in a total, and never on the share card', () => {
    const [with_, without] = [wallet([gap()]), wallet([gap({ inputValueUsd: null })])];
    expect(aggregate(with_)).toEqual(aggregate(without));
    const card = shareCard({ ...with_, owner: addressFrom(9), connected: null, receipt: null, showAddress: false, solPriceSource: 'coingecko' });
    expect(card.kind).toBe('card');
    expect(JSON.stringify(card)).not.toMatch(/values this amount|57\.79/);
  });
});

// ---- the SOL cross-check -----------------------------------------------------------------------------------------------

describe('the SOL price cross-check', () => {
  const at = (implied: string, over: Partial<AggregateInput> = {}) => aggregate(wallet([gap({ impliedSolUsd: d(implied) })], over));

  it('marks the totals approximate above 2%, in either direction, with one sentence saying by how much', () => {
    expect(at('61.5').solCheck?.text).toBe("Jupiter's SOL price differs from CoinGecko's by 2.5%, so dollar figures from sales could be off by about that much.");
    expect(at('58.5').solCheck?.differsBy.toFixed(3)).toBe('0.025');
  });

  it('says nothing at or below 2%, when there is nothing to compare, and in fallback', () => {
    expect(at('61.2').solCheck).toBeNull(); // exactly 2%
    expect(at('60.4').solCheck).toBeNull();
    expect(aggregate(wallet([gap()])).solCheck).toBeNull();
    expect(at('70', { solUsd: null }).solCheck).toBeNull();
    expect(at('70', { coingeckoUnavailable: true }).solCheck).toBeNull();
  });

  it('takes the middle of the quotes, so one odd answer does not decide', () => {
    const three = (a: string, b: string, c: string) => aggregate(wallet([a, b, c].map((v, i) => ({ ...gap({ impliedSolUsd: d(v) }), n: i + 1 })))).solCheck;
    expect(three('60.1', '60.2', '75')).toBeNull();
    expect(three('75', '75.5', '60.1')?.differsBy.gt(d('0.2'))).toBe(true);
  });

  it('changes nothing else', () => {
    const [marked, plain] = [at('70'), at('60')];
    expect({ ...marked, solCheck: null }).toEqual(plain);
  });
});

// ---- a pool whose other side is another token --------------------------------------------------------------------------

describe('a price pool paired with another token', () => {
  const recorded = () => {
    const f = loadFixture('coingecko', 'r33-composition-wallets');
    const mints = f.provenance.path.split('/multi/')[1]!.split(',');
    const parsed = tokensMultiSchemaFor(mints).safeParse(f.response.body ?? JSON.parse(f.response.bodyText!));
    if (!parsed.success) throw new Error('fixture');
    return new Map<string, (typeof parsed.data.read)[number]['topPools'][number]>(parsed.data.read.map((t) => [t.symbol as string, t.topPools[0]!]));
  };

  it('the five recorded cases read as another token, with no money figure; an ordinary pool reads as money', () => {
    const pools = recorded();
    for (const symbol of ['USDC', 'UST', 'xORCA', 'FIDA', 'JTO']) expect([symbol, pools.get(symbol)?.otherSide, pools.get(symbol)?.money], symbol).toEqual([symbol, 'token', null]);
    expect([pools.get('mihao')?.otherSide, pools.get('mihao')?.money?.asset]).toEqual(['money', 'SOL']);
  });

  const withPool = (pool: Partial<PoolFacts> | null) => line(wallet([{ n: 1, price: '100', quote: { sellableLamports: 900_000_000n }, pool }]));
  const PAIR = 'The pool behind this price pairs it with another token, not with SOL, USDC or USDT';

  it('is said when the other side is a token; the money fact stands in its place when it is SOL, USDC or USDT; nothing when not known', () => {
    expect(withPool({ otherSide: 'token' })).toContain(PAIR);
    expect(withPool({ otherSide: 'money', money: { asset: 'USDC', usd: d('7012.5') } })).toEqual(expect.arrayContaining(['The pool behind this price holds $7,012.50 of USDC']));
    expect(withPool({ otherSide: 'money', money: { asset: 'USDC', usd: d('7012.5') } })).not.toContain(PAIR);
    for (const quiet of [{ otherSide: 'unknown' as const }, {}, null]) expect(withPool(quiet)).not.toContain(PAIR);
  });
});

