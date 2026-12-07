import { describe, expect, it } from 'vitest';

import { createJupiterOrderClient } from '@client/jupiter-order';
import { WRAPPED_SOL_MINT } from '@core/constants';
import { createJupiterBuildClient } from '@server/clients/jupiter-build';

import { loadFixture } from './support/fixtures';
import { pacedWallet } from './support/rate-window';
import { fixtureStep, START, testIo } from './support/upstream';

const KEY = 'test-jupiter-key-not-real';
const XORCA = 'xorcaYqbXUNz3474ubUMJAdu2xgPsew3rUCe5ughT3N';
const GOFX = 'GFX1ZjR2P15tmrSwow6FjyDYcEkoFb4p4gJCpLBjaxHD';
const USER = '4mAeCBbUuRotXviibCCUQb6suij7fWoVv7sZvwvyG5XW';
const fx = (name: string) => fixtureStep('jupiter', name);
const request = { inputMint: XORCA, outputMint: WRAPPED_SOL_MINT, amount: 528_906n };

describe('Jupiter build client (server)', () => {
  const make = (steps: Parameters<typeof testIo>[0]) => {
    const t = testIo(steps);
    return { t, builder: createJupiterBuildClient({ apiKey: KEY, io: t.io }) };
  };
  const build = { ...request, taker: USER, slippageBps: 100 };

  it('builds from the typed five-field request, with the key in the header only, and returns the parts, the table addresses and the display figures', async () => {
    const { t, builder } = make([fx('build-xorca-sale-fresh')]);
    const outcome = await builder.build(build);
    expect(outcome.kind).toBe('ok');
    if (outcome.kind !== 'ok') return;
    expect(outcome.parts.instructions.length).toBeGreaterThan(2);
    expect(outcome.tableAddresses.length).toBeGreaterThan(0);
    expect(outcome.reported.inAmount).toBe('528906');
    const call = t.calls[0];
    expect(call?.headers['x-api-key']).toBe(KEY);
    const url = new URL(call?.url ?? '');
    expect(url.pathname).toBe('/swap/v2/build');
    expect([...url.searchParams.keys()].sort()).toEqual(['amount', 'inputMint', 'outputMint', 'slippageBps', 'taker']);
    expect(call?.url).not.toContain(KEY);
  });

  it('maps the recorded "Failed to get quotes" to no_quote, and any other 400 to an error', async () => {
    expect(await make([fx('order-quote-only-unroutable-400')]).builder.build(build)).toEqual({ kind: 'no_quote' });
    await expect(make([{ status: 400, body: { error: 'Invalid taker' } }]).builder.build(build)).rejects.toMatchObject({ code: 'validation' });
  });

  it('refuses a build response that carries a tip, a hostile body, or a bad request, and sends nothing for a bad request', async () => {
    const body = structuredClone(loadFixture<Record<string, unknown>>('jupiter', 'build-xorca-sale-fresh').response.body);
    if (!body) throw new Error('fixture');
    body['tipInstruction'] = { programId: '11111111111111111111111111111111', accounts: [], data: 'AgAAAAEAAAAAAAAA' };
    await expect(make([{ status: 200, body }]).builder.build(build)).rejects.toMatchObject({ code: 'malformed_response' });
    for (const hostile of ['hostile-build-missing-fields', 'hostile-order-extra-and-huge', 'hostile-order-malformed-json']) {
      await expect(make([fx(hostile)]).builder.build(build), hostile).rejects.toMatchObject({ code: 'malformed_response' });
    }
    const { t, builder } = make([fx('build-xorca-sale-fresh')]);
    await expect(builder.build({ ...build, taker: 'nope' })).rejects.toMatchObject({ code: 'validation' });
    await expect(builder.build({ ...build, amount: 0n })).rejects.toMatchObject({ code: 'validation' });
    await expect(builder.build({ ...build, slippageBps: 10_001 })).rejects.toMatchObject({ code: 'validation' });
    expect(t.calls).toHaveLength(0);
  });

  it('waits for the reset time Jupiter gives on a 429 and tries again, twice at most', async () => {
    const reset = String(Math.floor(START / 1000) + 3);
    const { t, builder } = make([{ status: 429, headers: { 'x-ratelimit-reset': reset }, body: {} }, fx('build-xorca-sale-fresh')]);
    expect((await builder.build(build)).kind).toBe('ok');
    expect(t.sleeps).toEqual([3_000]);
    const stuck = make([{ status: 429, body: {} }]);
    await expect(stuck.builder.build(build)).rejects.toMatchObject({ code: 'rate_limited' });
    expect(stuck.builder.attempts()).toBe(3);
  });
});

describe('Jupiter order client (browser, keyless)', () => {
  const make = (steps: Parameters<typeof testIo>[0]) => {
    const t = testIo(steps);
    return { t, order: createJupiterOrderClient({ io: t.io }) };
  };

  it('quotes without a key or a taker and returns the amounts exactly (bigint), the impact as a Decimal, and the quote time from the injected clock', async () => {
    const { t, order } = make([fx('order-quote-only-xorca')]);
    const outcome = await order.order(request);
    expect(outcome).toMatchObject({ kind: 'ok', inAmount: 528_906n, router: 'metis', quotedAt: START });
    if (outcome.kind === 'ok') expect(outcome.priceImpact?.toFixed()).toBe('-0.007836775227096552'); // priceImpact (percentage points) / 100
    const call = t.calls[0];
    expect(Object.keys(call?.headers ?? {})).not.toContain('x-api-key');
    const url = new URL(call?.url ?? '');
    expect([...url.searchParams.keys()].sort()).toEqual(['amount', 'inputMint', 'outputMint']);
  });

  it('maps exactly the two recorded refusals (HTTP 400) to noQuote; every other failure is an error, never a verdict (X6)', async () => {
    expect(await make([fx('order-quote-only-unroutable-400')]).order.order({ ...request, inputMint: GOFX })).toEqual({ kind: 'noQuote', tooMuch: false, partial: null });
    const tooMuch = fx('order-quote-only-insufficient-liquidity-400');
    expect(await make([tooMuch]).order.order({ ...request, amount: 67_156_178_296n })).toEqual({ kind: 'noQuote', tooMuch: true, partial: { inAmount: 28_950_750_591n, outAmount: 222_488_216n } });
    // A "part" that is not smaller than what was asked is not one; the answer is still "too much", never "no quote".
    expect(await make([tooMuch]).order.order({ ...request, amount: 1_000n })).toEqual({ kind: 'noQuote', tooMuch: true, partial: null });
    await expect(make([{ status: 400, body: { error: 'Something else' } }]).order.order(request)).rejects.toMatchObject({ code: 'validation' });
    await expect(make([{ status: 503, body: {} }]).order.order(request)).rejects.toMatchObject({ code: 'unavailable' });
    await expect(make([{ status: 429, body: {} }]).order.order(request)).rejects.toMatchObject({ code: 'rate_limited' });
  });

  it('retries a 5xx once, and rejects a hostile body', async () => {
    const { t, order } = make([{ status: 503, body: {} }, fx('order-quote-only-xorca')]);
    expect((await order.order(request)).kind).toBe('ok');
    expect(t.sleeps).toEqual([500]);
    for (const name of ['hostile-order-extra-and-huge', 'hostile-order-malformed-json']) await expect(make([fx(name)]).order.order(request), name).rejects.toMatchObject({ code: 'malformed_response' });
  });

  describe('pacing (a wallet of 40 tokens, valued largest first, one request after the other)', () => {
    it('is driven by the rate-limit headers: a window of 20 per 10 s is used in full, one wait for the reset, no 429', async () => {
      const r = await pacedWallet({ limit: 20, windowMs: 10_000, headers: 'full' }).value(40);
      expect(r.throttled).toBe(0);
      expect(r.sleeps).toEqual([10_000]);
      expect(r.firstThirtyMs).toBeLessThan(12_000);
      expect(r.allMs).toBeLessThan(13_000);
    });

    it('keeps the order of the calls and one request in flight when the scheduler fires all 40 at once', async () => {
      const w = pacedWallet({ limit: 20, windowMs: 10_000, headers: 'full' });
      const request = { inputMint: XORCA, outputMint: WRAPPED_SOL_MINT, amount: 1n };
      const order: number[] = [];
      await Promise.all(Array.from({ length: 40 }, (_, i) => w.order.order({ ...request, amount: BigInt(i + 1) }).then(() => order.push(i))));
      expect(order).toEqual(Array.from({ length: 40 }, (_, i) => i));
      expect(w.state.throttled).toBe(0);
    });

    it.each([
      ['no rate-limit headers', 'none'],
      ['unreadable rate-limit headers', 'garbled'],
      ['a reset time on a clock that is ten minutes off', 'clock-off'],
    ] as const)('falls back to the documented limit (30 per 60 s), never an observed one, with %s', async (_name, headers) => {
      const r = await pacedWallet({ limit: 30, windowMs: 60_000, headers }).value(40);
      expect(r.throttled).toBe(0);
      expect(r.firstThirtyMs).toBeLessThan(2_000); // the documented burst
      expect(r.allMs).toBeGreaterThan(59_000); // the 31st waits for the first to leave the 60-second window
      expect(r.allMs).toBeLessThan(62_000);
      expect(r.sleeps).toHaveLength(1);
    });

    it('does not trust a larger window than the documented one when the headers are missing', async () => {
      // The provider would allow 20 per 10 s; without headers we cannot know, so we still hold to 30 per 60 s.
      const r = await pacedWallet({ limit: 20, windowMs: 10_000, headers: 'none' }).value(40);
      expect(r.allMs).toBeGreaterThan(59_000);
    });

    it('recovers from a 429 that names its reset: waits for it, then goes on', async () => {
      const w = pacedWallet({ limit: 20, windowMs: 10_000, headers: 'full', foreign: { count: 20, agoMs: 4_000 } });
      const request = { inputMint: XORCA, outputMint: WRAPPED_SOL_MINT, amount: 528_906n };
      await expect(w.order.order(request)).rejects.toMatchObject({ code: 'rate_limited', status: 429 });
      const before = w.t.clock.now;
      expect((await w.order.order(request)).kind).toBe('ok');
      expect(w.t.clock.now - before).toBeGreaterThan(5_000); // the rest of the foreign requests' window, plus the margin
      expect(w.t.clock.now - before).toBeLessThan(8_000);
      expect(w.state.throttled).toBe(1);
    });

    it('recovers from a 429 without headers: backs off with growing waits and finishes, with few refusals', async () => {
      const r = await pacedWallet({ limit: 30, windowMs: 60_000, headers: 'none', foreign: { count: 29, agoMs: 5_000 } }).value(5);
      expect(r.throttled).toBeGreaterThan(0);
      expect(r.throttled).toBeLessThanOrEqual(8);
      expect(r.calls - r.throttled).toBe(5);
    });

    it('reports how long to wait when a slot cannot be had within the wait it was given', async () => {
      const w = pacedWallet({ limit: 20, windowMs: 10_000, headers: 'full', maxWaitMs: 1_000, foreign: { count: 20, agoMs: 1_000 } });
      const request = { inputMint: XORCA, outputMint: WRAPPED_SOL_MINT, amount: 528_906n };
      await expect(w.order.order(request)).rejects.toMatchObject({ code: 'rate_limited', status: 429 }); // learns the window from the 429
      const sent = w.t.calls.length;
      await expect(w.order.order(request)).rejects.toMatchObject({ code: 'rate_limited', retryAfterMs: expect.any(Number) as number });
      expect(w.t.calls.length).toBe(sent); // nothing was sent while the window was closed
    });
  });

  it('reads amounts as u64 or refuses the answer: 20 digits above 2^64 - 1 and leading zeros are not amounts', async () => {
    const body = fx('order-quote-only-xorca').response.body as Record<string, unknown>;
    for (const outAmount of ['18446744073709551616', '99999999999999999999', '007']) {
      await expect(make([{ status: 200, body: { ...body, outAmount } }]).order.order(request), outAmount).rejects.toMatchObject({ code: 'malformed_response' });
    }
    const build = createJupiterBuildClient({ apiKey: KEY, io: testIo([{ status: 200, body: { ...(fx('build-xorca-sale-fresh').response.body as object), outAmount: '18446744073709551616' } }]).io });
    await expect(build.build({ ...request, taker: USER, slippageBps: 100 })).rejects.toMatchObject({ code: 'malformed_response' });
  });

  it('refuses invalid inputs before sending', async () => {
    const { t, order } = make([fx('order-quote-only-xorca')]);
    await expect(order.order({ ...request, inputMint: 'nope' })).rejects.toMatchObject({ code: 'validation' });
    await expect(order.order({ ...request, amount: 0n })).rejects.toMatchObject({ code: 'validation' });
    expect(t.calls).toHaveLength(0);
  });
});

