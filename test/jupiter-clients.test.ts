import { describe, expect, it } from 'vitest';

import { createJupiterOrderClient } from '@client/jupiter-order';
import { WRAPPED_SOL_MINT } from '@core/constants';
import { createJupiterBuildClient } from '@server/clients/jupiter-build';

import { loadFixture } from './support/fixtures';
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
    if (outcome.kind === 'ok') expect(outcome.priceImpactPct.toFixed()).toBe('-0.007836775227096552');
    const call = t.calls[0];
    expect(Object.keys(call?.headers ?? {})).not.toContain('x-api-key');
    const url = new URL(call?.url ?? '');
    expect([...url.searchParams.keys()].sort()).toEqual(['amount', 'inputMint', 'outputMint']);
  });

  it('maps exactly "Failed to get quotes" (HTTP 400) to noQuote; every other failure is an error, never a verdict (X6)', async () => {
    expect(await make([fx('order-quote-only-unroutable-400')]).order.order({ ...request, inputMint: GOFX })).toEqual({ kind: 'noQuote' });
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

  it('paces itself: ten at once, then one a second, and it stops when the window says it is nearly used up', async () => {
    const { t, order } = make([{ status: 200, headers: { 'x-ratelimit-remaining': '19' }, body: fx('order-quote-only-xorca').response.body }]);
    for (let i = 0; i < 12; i += 1) await order.order(request);
    expect(t.sleeps).toEqual([1_000, 1_000]);
    const limited = make([{ status: 200, headers: { 'x-ratelimit-remaining': '2', 'x-ratelimit-reset': String(Math.floor(START / 1000) + 5) }, body: fx('order-quote-only-xorca').response.body }]);
    await limited.order.order(request);
    await expect(limited.order.order(request)).rejects.toMatchObject({ code: 'rate_limited', retryAfterMs: expect.any(Number) as number });
    expect(limited.t.calls).toHaveLength(1); // the second request was not sent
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

