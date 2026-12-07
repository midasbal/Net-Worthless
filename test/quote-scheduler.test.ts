// R2.2: the quote planner and scheduler. The real keyless order client and its pacer over a scripted Jupiter with an injected
// clock; the "Failed to get quotes" body is the recorded one.
import { describe, expect, it } from 'vitest';

import { createJupiterOrderClient } from '@client/jupiter-order';
import { createQuoteScheduler, type QuoteProgress } from '@client/quote-scheduler';
import type { MarketDataState, QuoteResult, TokenAccount } from '@core/domain';
import { quoteAllowsBurn } from '@core/gate';
import { holdingsOf, valueHolding, type MarketReading, type ValuedHolding } from '@core/market';
import { parseDecimal } from '@core/money';
import { lamportsUsd, planQuotes, sellableLamports, SOL_MINT, transferFeeOn } from '@core/sellable';

import { loadFixture } from './support/fixtures';
import { addressFrom } from './support/token-bytes';

const T0 = 1_800_000_000_000;
const mint = (n: number) => addressFrom(n);
const NO_QUOTE = loadFixture('jupiter', 'order-quote-only-unroutable-400').response;

interface Holding {
  value?: string | null;
  old?: boolean;
  state?: 'read' | 'unlisted' | 'unreadable';
  reserve?: string;
  amounts?: bigint[];
  frozen?: boolean[];
  extensions?: unknown[];
  mint?: string;
}
/** A holding whose one-token price makes it worth `value`. */
function holding(n: number, o: Holding = {}): ValuedHolding {
  const id = o.mint ?? mint(n);
  const accounts = (o.amounts ?? [1_000_000n]).map(
    (amount, i) => ({ mint: id, amount, decimals: 6, frozen: o.frozen?.[i] ?? false, isNative: id === SOL_MINT, display: null, condition: { kind: 'holding' }, flags: [], accountExtensions: [], mintExtensions: o.extensions ?? [], closeAuthority: null }) as unknown as TokenAccount,
  );
  const price = o.value === null ? null : { usd: parseDecimal(o.value ?? '1'), status: o.old ? ('old' as const) : ('current' as const), lastTradeAt: null };
  const reading: MarketReading = o.state && o.state !== 'read' ? { marketData: o.state, fetchedAt: T0 } : { marketData: 'read', fetchedAt: T0, price, token: { decimals: 6, totalReserveUsd: parseDecimal(o.reserve ?? '100'), topPools: [] } as never };
  return valueHolding(holdingsOf(accounts)[0]!, reading);
}

type Reply = { status: number; body?: unknown; headers?: Record<string, string> };
const ok = (out: string, impactPercent = -1, headers?: Record<string, string>): Reply => ({ status: 200, body: { inAmount: '1', outAmount: out, priceImpact: impactPercent, router: 'metis' }, ...(headers ? { headers } : {}) });
const none: Reply = { status: NO_QUOTE.status, body: NO_QUOTE.body };

/** Jupiter answers `reply(mint, amount, request number)`; the clock moves only when something sleeps. */
function world(reply: (mint: string, amount: bigint, n: number) => Reply) {
  let now = T0;
  const asked: { mint: string; amount: bigint; at: number }[] = [];
  const io = {
    clock: { now: () => now },
    sleep: async (ms: number) => void (now += ms),
    random: () => 0.5,
    log: () => undefined,
    fetch: async (input: string | URL) => {
      const q = new URL(String(input)).searchParams;
      asked.push({ mint: q.get('inputMint')!, amount: BigInt(q.get('amount')!), at: now - T0 });
      expect(q.get('outputMint')).toBe(SOL_MINT);
      expect(q.has('taker')).toBe(false);
      const r = reply(q.get('inputMint')!, BigInt(q.get('amount')!), asked.length);
      return new Response(JSON.stringify(r.body ?? {}), { status: r.status, headers: r.headers ?? {} });
    },
  };
  const scheduler = createQuoteScheduler({ order: createJupiterOrderClient({ io }).order, clock: io.clock, sleep: io.sleep });
  return { scheduler, asked, pass: (ms: number) => void (now += ms), elapsed: () => now - T0 };
}
const results = (p: QuoteProgress, ...ns: number[]) => ns.map((n) => p.results.get(mint(n) as never) as QuoteResult);
const kinds = (p: QuoteProgress, ...ns: number[]) => results(p, ...ns).map((r) => (r.kind === 'noQuote' ? `${r.kind} ${r.scope}` : r.kind === 'skipped' ? `${r.kind} ${r.reason}` : r.kind));

describe('what is asked, and in what order', () => {
  it('current prices largest first, then old ones, then what could not be priced; unlisted only when asked', () => {
    const list = [holding(1, { state: 'unlisted' }), holding(2, { value: '3' }), holding(3, { value: '900', old: true }), holding(4, { value: '70' }), holding(5, { state: 'unreadable' }), holding(6, { value: null }), holding(7, { value: '5', old: true })];
    const order = (unlisted: boolean) => planQuotes(list, { unlisted }).jobs.map((j) => j.mint);
    expect(order(false)).toEqual([4, 2, 3, 7, 5, 6].map(mint));
    expect(order(true)).toEqual([4, 2, 3, 7, 5, 6, 1].map(mint));
  });

  it('skips dust, an empty pool and what cannot be moved, and asks only for the movable part', () => {
    const plan = planQuotes([
      holding(1, { value: '0.04' }),
      holding(2, { reserve: '0' }),
      holding(3, { frozen: [true] }),
      holding(4, { amounts: [3_000_000n, 2_000_000n], frozen: [true, false] }),
      holding(5, { extensions: [{ kind: 'nonTransferable' }] }),
      holding(6, { state: 'unlisted' }),
    ]);
    expect(plan.jobs.map((j) => [j.mint, j.amount])).toEqual([[mint(4), 2_000_000n]]);
    expect([1, 2, 3, 5, 6].map((n) => (plan.skipped.get(mint(n) as never) as { reason: string }).reason)).toEqual(['dust', 'zero-reserve', 'cannot-move', 'cannot-move', 'unlisted']);
  });
});

describe('never more than could be got', () => {
  const fee = (basisPoints: number, maximumFee: bigint) => ({ epoch: 1n, basisPoints, maximumFee });
  const config = (older: ReturnType<typeof fee>, newer: ReturnType<typeof fee>) => [{ kind: 'transferFeeConfig', older, newer }] as never;

  it('takes the larger transfer fee, rounded up and capped, and rounds what is left down', () => {
    expect(transferFeeOn(1_001n, config(fee(100, 10n ** 9n), fee(50, 10n ** 9n)))).toBe(11n);
    expect(transferFeeOn(10n ** 9n, config(fee(100, 500n), fee(200, 700n)))).toBe(700n);
    expect(transferFeeOn(5n, config(fee(10_000, 10n ** 9n), fee(0, 0n)))).toBe(5n);
    expect(transferFeeOn(10n ** 9n, [])).toBe(0n);
    expect(sellableLamports(1_000n, 3n, 1n)).toBe(666n); // 666.67 is not rounded up
    expect(lamportsUsd(1_234_567_891n, parseDecimal('62.1')).toFixed()).toBe('76.6666660311'); // exact
  });

  it('a transfer-fee token is approximate and worth the quote less the fee; the quote itself is kept', async () => {
    const w = world(() => ok('1000000', -59.58));
    const done = await w.scheduler.run(planQuotes([holding(1, { extensions: config(fee(500, 10n ** 12n), fee(500, 10n ** 12n)) as unknown as unknown[] })]));
    const r = results(done, 1)[0] as Extract<QuoteResult, { kind: 'ok' }>;
    expect([r.sellable, r.quotedOut, r.priceImpact?.toFixed(), r.approximate, r.quotedAt]).toEqual([950_000n, 1_000_000n, '-0.5958', true, T0]);
  });

  it('counts wrapped SOL as itself without asking', async () => {
    const w = world(() => none);
    const done = await w.scheduler.run(planQuotes([holding(0, { mint: SOL_MINT, amounts: [5_000_000_000n], reserve: '0' })]));
    expect(done.results.get(SOL_MINT as never)).toMatchObject({ kind: 'ok', sellable: 5_000_000_000n, approximate: false });
    expect(w.asked).toEqual([]);
  });
});

describe('no quote, or an error', () => {
  it('a plain "Failed to get quotes" is "no quote at any size" after one quote, whatever the holding is worth', async () => {
    const w = world(() => none);
    const done = await w.scheduler.run(planQuotes([holding(1, { value: '900' }), holding(2, { value: '0.5' })]));
    expect(kinds(done, 1, 2)).toEqual(['noQuote atAnySize', 'noQuote atAnySize']);
    expect(w.asked.map((a) => a.mint)).toEqual([mint(1), mint(2)]);
  });

  it('"Insufficient liquidity" that names no part is asked at 10 % and 1 % for one, and stays "not at once" even if both are refused', async () => {
    const tooMuch: Reply = { status: 400, body: { error: 'Insufficient liquidity' } };
    const w = world((m, amount) => (amount === 1_000_000n ? tooMuch : m === mint(1) && amount === 10_000n ? ok('5') : none));
    const done = await w.scheduler.run(planQuotes([holding(1, { value: '9' }), holding(2, { value: '0.5' })]));
    expect(results(done, 1, 2)).toMatchObject([{ scope: 'atFullSize', part: { amount: 10_000n, sellable: 5n } }, { scope: 'atFullSize', part: null }]);
    expect(w.asked.map((a) => [a.mint, a.amount])).toEqual([1, 2].flatMap((n) => [1_000_000n, 100_000n, 10_000n].map((amount) => [mint(n), amount])));
  });

  it('"Insufficient liquidity" is "not at once", with the part Jupiter named and no ladder; a total loss that pays is no figure', async () => {
    const tooMuch = loadFixture('jupiter', 'order-quote-only-insufficient-liquidity-400').response;
    const w = world((m) => (m === mint(1) ? { status: tooMuch.status, body: tooMuch.body } : ok('5', -100)));
    const done = await w.scheduler.run(planQuotes([holding(1, { value: '70', amounts: [67_156_178_296n] }), holding(2, { value: '0.5' })]));
    expect(results(done, 1)[0]).toMatchObject({ kind: 'noQuote', scope: 'atFullSize', part: { amount: 28_950_750_591n, sellable: 222_488_216n } });
    expect(results(done, 2)[0]).toMatchObject({ kind: 'ok', priceImpact: null, sellable: 5n });
    expect(w.asked).toHaveLength(2);
  });

  it('anything else is asked once more at the end, and stays an error, never a verdict', async () => {
    let first = true;
    const w = world((m) => {
      if (m === mint(1)) return { status: 400, body: { error: 'Insufficient funds' } };
      if (m === mint(2) && first) return (first = false), { status: 500 };
      return ok('7');
    });
    const done = await w.scheduler.run(planQuotes([holding(1, { value: '9' }), holding(2, { value: '8' }), holding(3, { value: '7' })]));
    expect(kinds(done, 1, 2, 3)).toEqual(['error', 'ok', 'ok']);
    expect(done.results.get(mint(1) as never)).toMatchObject({ transient: true });
    expect(w.asked.filter((a) => a.mint === mint(1))).toHaveLength(2);
    expect([done.done, done.total]).toEqual([3, 3]);
  });
});

describe('pace, progress and age', () => {
  const holdings = (n: number) => Array.from({ length: n }, (_, i) => holding(i + 1, { value: String(1000 - i) }));

  it('follows the answers’ headers: goes while a slot is left, then waits for the reset', async () => {
    const reset = String(T0 / 1000 + 10);
    // The third answer says the window is used up.
    const w = world((_m, _a, n) => ok('1', 0, { 'x-ratelimit-current': String(n), 'x-ratelimit-remaining': String(n === 3 ? 0 : 2), 'x-ratelimit-reset': reset }));
    await w.scheduler.run(planQuotes(holdings(4)));
    expect(w.asked.map((a) => a.at)).toEqual([0, 0, 0, 11_000]);
  });

  it('without headers keeps the documented 30 requests in 60 seconds', async () => {
    const w = world(() => ok('1'));
    await w.scheduler.run(planQuotes(holdings(31)));
    expect([w.asked[29]?.at, w.asked[30]?.at]).toEqual([0, 60_250]);
  });

  it('waits out a 429 and asks the same holding again', async () => {
    const w = world((_m, _a, n) => (n === 1 ? { status: 429, headers: { 'x-ratelimit-current': '31', 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(T0 / 1000 + 4) } } : ok('1')));
    const done = await w.scheduler.run(planQuotes(holdings(2)));
    expect(kinds(done, 1, 2)).toEqual(['ok', 'ok']);
    expect(w.asked.map((a) => [a.mint, a.at])).toEqual([[mint(1), 0], [mint(1), 5_000], [mint(2), 5_000]]);
  });

  it('reports after every holding, in order, and stops when told to', async () => {
    const w = world(() => ok('1'));
    const stop = new AbortController();
    const seen: string[] = [];
    const done = await w.scheduler.run(planQuotes([...holdings(3), holding(9, { value: '0.01' })]), {
      signal: stop.signal,
      onProgress: (p) => {
        seen.push(`${p.done}/${p.total} ${kinds(p, 1, 2, 3).join()}`);
        if (p.done === 2) stop.abort();
      },
    });
    expect(seen).toEqual(['0/3 pending,pending,pending', '1/3 ok,pending,pending', '2/3 ok,ok,pending']);
    expect([w.asked.length, kinds(done, 9)]).toEqual([2, ['skipped dust']]);
  });

  it('reuses a quote for a minute, then asks again; a failed re-quote keeps the old one with its time', async () => {
    let down = false;
    const w = world(() => (down ? { status: 500 } : ok('42')));
    const plan = planQuotes([holding(1)]);
    await w.scheduler.run(plan);
    w.pass(59_000);
    await w.scheduler.run(plan);
    expect(w.asked).toHaveLength(1);
    w.pass(1_000);
    down = true;
    const done = await w.scheduler.run(plan);
    expect(w.asked.length).toBeGreaterThan(1);
    expect(results(done, 1)[0]).toMatchObject({ kind: 'ok', sellable: 42n, quotedAt: T0 });
  });

  it('for a burn (fresh) asks again at once, and an error is never covered by the earlier "no quote"', async () => {
    let down = false;
    const w = world(() => (down ? { status: 500 } : none));
    const plan = planQuotes([holding(1)]);
    await w.scheduler.run(plan);
    await w.scheduler.run(plan, { fresh: true });
    expect(w.asked).toHaveLength(2);
    down = true;
    expect(kinds(await w.scheduler.run(plan, { fresh: true }), 1)).toEqual(['error']);
  });
});

describe('what may count towards a burn (SPEC 6)', () => {
  const noQuote = (scope: 'atFullSize' | 'atAnySize'): QuoteResult => ({ kind: 'noQuote', scope, part: null, quotedAt: T0 });
  // Every kind of result there is: a new one does not compile until it is placed here.
  const EVERY: Record<QuoteResult['kind'], readonly QuoteResult[]> = {
    pending: [{ kind: 'pending' }],
    skipped: (['dust', 'unlisted', 'collectible', 'zero-reserve', 'cannot-move'] as const).map((reason) => ({ kind: 'skipped', reason })),
    ok: [{ kind: 'ok', sellable: 0n as never, quotedOut: 0n as never, priceImpact: null, quotedAt: T0, approximate: false }],
    noQuote: [noQuote('atFullSize'), noQuote('atAnySize')],
    error: [{ kind: 'error', transient: true, code: 'validation' }, { kind: 'error', transient: false, code: 'forbidden' }],
  };
  const STATES: Record<MarketDataState, boolean> = { read: true, unlisted: true, unreadable: false, unchecked: false };

  it('only a plain "no quote", for a token CoinGecko answered about', () => {
    const allowed: string[] = [];
    for (const state of Object.keys(STATES) as MarketDataState[]) {
      for (const quote of Object.values(EVERY).flat()) if (quoteAllowsBurn(quote, state)) allowed.push(`${state} ${JSON.stringify(quote, (_, v) => (typeof v === 'bigint' ? String(v) : (v as unknown)))}`);
    }
    expect(allowed).toEqual((['read', 'unlisted'] as const).map((state) => `${state} ${JSON.stringify(noQuote('atAnySize'))}`));
  });

  it('through the real client: an unknown refusal and "Insufficient liquidity", with or without a usable part, never qualify', async () => {
    const answers: Record<string, Reply> = {
      [mint(1)]: { status: 400, body: { error: 'No route for you' } }, // wording we do not know
      [mint(2)]: { status: 400, body: { error: 'Insufficient liquidity' } },
      [mint(3)]: { status: 400, body: { error: 'Insufficient liquidity', info: { partialInAmount: '10', partialOutAmount: '1' } } },
      [mint(4)]: none,
    };
    const w = world((m) => answers[m]!);
    const done = await w.scheduler.run(planQuotes([1, 2, 3, 4].map((n) => holding(n, { state: 'unlisted' })), { unlisted: true }));
    expect([1, 2, 3, 4].map((n) => [kinds(done, n)[0], quoteAllowsBurn(results(done, n)[0]!, 'unlisted')])).toEqual([
      ['error', false],
      ['noQuote atFullSize', false],
      ['noQuote atFullSize', false],
      ['noQuote atAnySize', true],
    ]);
  });

  it('a run cancelled among the smaller sizes keeps what Jupiter already said, which is not "any size"', async () => {
    const stop = new AbortController();
    const w = world(() => {
      stop.abort();
      return { status: 400, body: { error: 'Insufficient liquidity' } };
    });
    const done = await w.scheduler.run(planQuotes([holding(1, { value: '9' })]), { signal: stop.signal });
    expect([kinds(done, 1), w.asked.length]).toEqual([['noQuote atFullSize'], 1]);
  });
});
