// R4.2: burn and close, over the real gate, collector, quote scheduler, planner, wallet session and executor. The chain is the model
// of test/support/chain-model.ts, Jupiter answers from a set of mints that sell, CoinGecko's answers are given here (test-input),
// the wallet signs with the RFC 8032 vectors, and "send" only records what it was given.
import { describe, expect, it } from 'vitest';

import { ReadError, readWallet } from '@client/account-reader';
import { createBurnController, type BurnController, type BurnReview } from '@client/burn-controller';
import { createJupiterOrderClient } from '@client/jupiter-order';
import { createQuoteScheduler } from '@client/quote-scheduler';
import type { Mint } from '@core/address';
import { planBatches } from '@core/batch-planner';
import { grantConsent, requiredTexts, typedMatches, type ConsentedBurn, type ConsentToken } from '@core/consent';
import { BURN_TEXT } from '@core/copy/burn';
import { FALLBACK_TEXT } from '@core/copy/fallback';
import { createCoinGeckoStatus } from '@core/fallback';
import { KEEP_REASON } from '@core/copy/gate';
import { RECEIPT_TEXT, RUN_TEXT } from '@core/copy/run';
import { SIGN_REFUSED } from '@core/copy/wallet';
import type { QuoteResult } from '@core/domain';
import { createGateApproved } from '@core/gate/factory';
import type { MarketReading } from '@core/market';
import type { RecordReading } from '@core/market-analysis';
import { marketFacts, type PoolHistory, type PoolRef } from '@core/market-record';
import { parseDecimal } from '@core/money';
import { classifyChecked } from '@core/no-market';
import { decodeTransaction, fromBase64 } from '@core/solana';
import type { UntrustedText } from '@core/untrusted-text';

import { RENT, type Token } from './support/chain-model';
import { OWNER, T0, world } from './support/execution-world';
import { addressFrom } from './support/token-bytes';
import { signedByOne } from './support/wallet-double';
import type { DoubleOptions } from './support/wallet-double';

const viewed = { address: OWNER, ownerKind: 'wallet' as const };
const mint = (n: number) => addressFrom(500 + n) as Mint;
/** An address only a program can sign for (checked on chain at R4.1). */
const PROGRAM = '5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1';
const DAY = 86_400;
const TODAY = Math.floor(T0 / 1000 / DAY) * DAY;
const tail = (m: Mint, n = 4) => m.slice(-n);

/** Held tokens by number: 5 whole tokens of mint(n) in account(n). */
const held = (...n: number[]): Record<number, Token> => Object.fromEntries(n.map((i) => [i, { amount: 5_000_000n, mint: mint(i) }]));

/** A listed token at an old price, with one pool that last traded `days` ago. */
const listed = (symbol: string, usd: string, days = 120) => ({ symbol: symbol as UntrustedText, usd, days });
interface Setup {
  listed?: Record<number, ReturnType<typeof listed>>;
  wallet?: DoubleOptions;
  /** False: the empty accounts are left unticked. */
  emptiesToo?: boolean;
  /** A blockhash arrives after an approval's minute is up, this many times (test-input: a slow network). */
  slowBlockhashes?: number;
  /** Run once, as the executor takes over and before it reads the chain: where a balance can move under it. */
  beforeRun?: (model: Awaited<ReturnType<typeof world>>['model']) => void;
}

async function setup(tokens: Record<number, Token>, options: Setup = {}) {
  const w = await world(tokens, options.wallet ? { wallet: options.wallet } : {});
  const direct = w.deps.rpc;
  let slow = options.slowBlockhashes ?? 0;
  // Put in place before the executor is made over it.
  Object.assign(w.deps, {
    rpc: async (body: Record<string, unknown>) => {
      if (body['method'] === 'getLatestBlockhash' && slow > 0) {
        slow -= 1;
        await w.deps.sleep(61_000);
      }
      return direct(body);
    },
  });
  const sells = new Set<string>();
  const asked: string[] = [];
  const quotes = createQuoteScheduler({
    order: createJupiterOrderClient({
      io: {
        clock: w.deps.clock,
        sleep: w.deps.sleep,
        random: () => 0.5,
        log: () => undefined,
        fetch: async (url: string | URL) => {
          const input = new URL(String(url)).searchParams.get('inputMint')!;
          asked.push(input);
          return sells.has(input) ? Response.json({ inAmount: '1', outAmount: '5', priceImpact: -1, router: 'r' }) : Response.json({ error: 'Failed to get quotes' }, { status: 400 });
        },
      },
    }).order,
    clock: w.deps.clock,
    sleep: w.deps.sleep,
  });
  const of = (m: string) => Object.entries(options.listed ?? {}).find(([n]) => mint(Number(n)) === m)?.[1];
  const reading = (m: string): MarketReading => {
    const l = of(m);
    const fetchedAt = w.deps.clock.now();
    if (!l) return { marketData: 'unlisted', fetchedAt };
    return { marketData: 'read', fetchedAt, token: { name: l.symbol, symbol: l.symbol, imageUrl: null, decimals: 6, totalReserveUsd: parseDecimal('3'), volume24hUsd: parseDecimal('0'), topPools: [] }, price: { usd: parseDecimal(l.usd), status: 'old', lastTradeAt: TODAY - l.days * DAY + 60 } };
  };
  const record = (m: string): RecordReading => {
    const l = of(m);
    if (!l) return { state: 'no-pool' };
    const pool: PoolRef = { address: 'p', createdAt: null };
    const history: PoolHistory = { pool, candles: new Map([[TODAY - l.days * DAY, { timestamp: TODAY - l.days * DAY, close: parseDecimal('1'), volumeUsd: parseDecimal('100') }]]), recentRead: true, startReached: true };
    return { state: 'read', facts: marketFacts([history], { pools: [pool], more: false }, w.deps.clock.now()), pools: { listed: 1, checked: 1, more: false } };
  };
  const wallet = (owner: string) => readWallet(owner, { rpc: w.deps.rpc, clock: w.deps.clock });
  /** Run when the gate asks for CoinGecko's data: where an outage would be learned of. */
  const hooks: { onMarket?: () => void } = {};
  const market = async (mints: readonly string[]) => {
    hooks.onMarket?.();
    return new Map(mints.map((m) => [m, reading(m)]));
  };
  const status = createCoinGeckoStatus();
  const real = w.executor();
  let once = options.beforeRun;
  const executor: typeof real = {
    ...real,
    run: (...args) => {
      once?.(w.model);
      once = undefined;
      return real.run(...args);
    },
  };
  const controller = createBurnController({ wallet, market, quotes, records: async (m) => record(m), clock: w.deps.clock, executor, session: w.deps.session, coingecko: status.state });

  const screen = async () => {
    const read = await wallet(OWNER);
    const mints = read.accounts.flatMap((a) => (a.mint && a.amount ? [a.mint as string] : []));
    return { accounts: read.accounts, readings: await market(mints), quotes: new Map<string, QuoteResult>(mints.map((m) => [m, of(m) ? { kind: 'noQuote', scope: 'atAnySize', part: null, quotedAt: w.deps.clock.now() } : { kind: 'skipped', reason: 'unlisted' }])) };
  };
  /** Opens the step, checks, and ticks the tokens named, one at a time. */
  const ticked = async (...n: number[]) => {
    controller.open(viewed, await screen());
    // The empty accounts are a choice of their own: these tests tick it where there are any (account 7 and 8).
    controller.tickEmpties(Object.keys(tokens).some((k) => k === '7' || k === '8') && options.emptiesToo !== false);
    await controller.check();
    for (const i of n) expect(controller.tick(mint(i), true), `tick ${i}`).toBe(true);
    const result = await controller.review();
    if (result.kind !== 'review') throw new Error(result.explanation);
    return result.review;
  };
  /** Of each transaction sent: how many burns and closes it holds. */
  const sentShape = () => w.sent.map((s) => decodeTransaction(fromBase64(s.transaction)).instructions).map((ix) => `${ix.filter((i) => i.data[0] === 15).length} burn ${ix.filter((i) => i.data[0] === 9).length} close`);
  return { ...w, controller, screen, ticked, sells, asked, sentShape, status, hooks };
}

const rows = (c: BurnController) => c.getState().rows.map((r) => [r.mint, r.state, r.ticked]);
const row = (c: BurnController, m: Mint) => c.getState().rows.find((r) => r.mint === m)!;
const typed = (review: BurnReview) => new Map(review.items.flatMap((i) => (i.required ? [[i.mint, i.required.text] as const] : [])));

describe('what may be ticked', () => {
  it('nothing is ticked for the user, and there is no way to tick several', async () => {
    const w = await setup(held(1, 2));
    w.controller.open(viewed, await w.screen());
    expect(rows(w.controller).map((r) => r.slice(1))).toEqual([['not-checked', false], ['not-checked', false]]);
    expect([w.controller.tick(mint(1), true), w.asked.length]).toEqual([false, 0]);
    await w.controller.check();
    expect(rows(w.controller).map((r) => r.slice(1))).toEqual([['offered', false], ['offered', false]]);
    expect(Object.keys(w.controller).sort()).toEqual(['check', 'confirm', 'getState', 'open', 'review', 'subscribe', 'tick', 'tickEmpties']);
    expect(w.controller.getState().emptiesTicked).toBe(false);
    expect(await w.controller.review()).toEqual({ kind: 'nothing', explanation: BURN_TEXT.nothingTicked });
  });

  it('warns on every unlisted row, and never offers a program-minted token', async () => {
    const w = await setup({ ...held(1), 2: { amount: 5_000_000n, mint: mint(2), mintAuthority: PROGRAM }, 3: { amount: 5_000_000n, mint: mint(3), frozen: true } });
    w.controller.open(viewed, await w.screen());
    await w.controller.check();
    expect([row(w.controller, mint(1)).text, row(w.controller, mint(2))]).toEqual([BURN_TEXT.unlisted, expect.objectContaining({ state: 'kept', text: KEEP_REASON['program-minted'] })]);
    expect(w.controller.tick(mint(2), true)).toBe(false);
    // Frozen with a balance is not even listed here.
    expect(w.controller.getState().rows.map((r) => r.mint).sort()).toEqual([mint(1), mint(2)].sort());
  });

  it('never offers a token that still trades, and no type lets one be handed to the planner', async () => {
    const w = await setup(held(1), { listed: { 1: listed('AAA', '1', 5) } });
    w.controller.open(viewed, await w.screen());
    await w.controller.check();
    expect([row(w.controller, mint(1)).state, w.controller.tick(mint(1), true)]).toEqual(['kept', false]);
    const reading = await readWallet(OWNER, { rpc: w.deps.rpc, clock: w.deps.clock });
    const facts = { account: reading.accounts[0]!.address, mint: mint(1), rawAmount: reading.accounts[0]!.amount!, decimals: 6, program: 'token' as const, expiresAt: Number.MAX_SAFE_INTEGER };
    // @ts-expect-error plain facts are not a ConsentedBurn: only consent.ts makes one, from what only the gate makes
    expect(planBatches({ reading, burns: [facts], nowMs: T0, priorityEstimate: null }).burns).toEqual([]);
  });

  it('plans a burn only with the consent stamp, which cannot be forged, copied or kept past its approval', async () => {
    const w = await setup(held(1));
    const reading = await readWallet(OWNER, { rpc: w.deps.rpc, clock: w.deps.clock });
    const approval = createGateApproved({ account: reading.accounts[0]!.address, mint: mint(1), rawAmount: reading.accounts[0]!.amount!, decimals: 6, program: 'token', expiresAt: T0 + 60_000, ask: { typed: true, symbol: null } });
    const plan = (burns: ConsentedBurn[], nowMs = T0) => planBatches({ reading, burns, nowMs, priorityEstimate: null }).burns.length;
    // @ts-expect-error an approval alone is not a consented burn
    expect(plan([approval])).toBe(0);
    // @ts-expect-error nor can the type be written by hand: it carries a brand only consent.ts gives
    const forged: ConsentedBurn = { approval };
    expect(plan([forged])).toBe(0);
    const grant = (text: string) => grantConsent({ approvals: [approval], ticked: [approval.mint], held: [], typed: new Map([[approval.mint, text]]) });
    expect([grant('nope').burns, grant('nope').refused]).toEqual([[], [approval.mint]]);
    const [stamped] = grant(tail(mint(1))).burns;
    expect([plan([stamped!]), plan([{ ...stamped! }]), plan([stamped!], T0 + 60_000), Object.isFrozen(stamped)]).toEqual([1, 0, 0, true]);
  });
});

describe('the typed confirmation (SPEC 4.5, A15)', () => {
  const token = (n: number, symbol: string | null, isTyped = true): ConsentToken => ({ mint: mint(n), symbol: symbol as UntrustedText | null, typed: isTyped });
  const asks = (tokens: ConsentToken[], others: ConsentToken[] = []) => [...requiredTexts(tokens, [...tokens, ...others]).values()];

  it('asks the symbol where it says which token is meant, and the mint’s last four otherwise', () => {
    expect(asks([token(1, 'WIF')])).toEqual([{ kind: 'symbol', text: 'WIF' }]);
    const mintOf = { kind: 'mint', text: tail(mint(1)) };
    // Unlisted (no symbol to trust), empty, not ASCII (full-width letters, a Cyrillic look-alike), or held twice.
    for (const symbol of [null, '', 'ＵＳＤＣ', 'USДC']) expect(asks([token(1, symbol)]), String(symbol)).toEqual([mintOf]);
    expect(asks([token(1, 'USDC')], [token(2, 'usdc', false)])).toEqual([mintOf]);
    expect(asks([token(1, 'WIF', false)])).toEqual([null]);
  });

  it('asks eight characters when two ticked tokens end alike', () => {
    const a = `${'1'.repeat(36)}AAAAwxyz` as Mint;
    const b = `${'1'.repeat(36)}BBBBwxyz` as Mint;
    const both = requiredTexts([{ mint: a, symbol: null, typed: true }, { mint: b, symbol: null, typed: true }], []);
    expect([both.get(a), both.get(b)]).toEqual([{ kind: 'mint', text: 'AAAAwxyz' }, { kind: 'mint', text: 'BBBBwxyz' }]);
  });

  it('matches symbols after NFKC and in any case, mint characters exactly', () => {
    const symbol = { kind: 'symbol', text: 'WIF' } as const;
    expect([' wif ', 'Wif', 'ＷＩＦ'].map((t) => typedMatches(symbol, t))).toEqual([true, true, true]);
    expect([typedMatches(symbol, 'WIFE'), typedMatches(symbol, ''), typedMatches(symbol, undefined)]).toEqual([false, false, false]);
    const end = { kind: 'mint', text: 'aB3d' } as const;
    expect([typedMatches(end, 'aB3d'), typedMatches(end, 'AB3D'), typedMatches(null, undefined)]).toEqual([true, false, true]);
  });

  it('a text that does not match: nothing is signed, and the same review can still be confirmed', async () => {
    const w = await setup(held(1));
    const review = await w.ticked(1);
    expect([review.items[0]!.required, review.items[0]!.ask, review.items[0]!.warning]).toEqual([{ kind: 'mint', text: tail(mint(1)) }, BURN_TEXT.typeMint(4), BURN_TEXT.unlisted]);
    for (const wrong of [new Map<Mint, string>(), new Map([[mint(1), 'nope']])]) {
      expect(await w.controller.confirm(review, wrong)).toMatchObject({ kind: 'nothing-burned', explanation: BURN_TEXT.mismatch, mismatched: [mint(1)] });
    }
    expect([w.wallet.calls.length, w.sent.length]).toEqual([0, 0]);
    expect(await w.controller.confirm(review, typed(review))).toMatchObject({ kind: 'done', burned: [mint(1)] });
  });

  it('under $1 the tick is enough: nothing is sold, so there is no price-impact question', async () => {
    const w = await setup(held(1, 2), { listed: { 1: listed('AAA', '0.1'), 2: listed('BBB', '0.5') } });
    const review = await w.ticked(1, 2);
    expect(review.items.map((i) => i.required)).toEqual(expect.arrayContaining([null, { kind: 'symbol', text: 'BBB' }]));
    expect(await w.controller.confirm(review, new Map([[mint(2), 'bbb']]))).toMatchObject({ kind: 'done' });
  });
});

describe('fallback mode: burning is off (SPEC 11)', () => {
  const gone = (w: Awaited<ReturnType<typeof setup>>) => w.status.failed('coingecko_unavailable');

  it('offers nothing, asks nothing and says why', async () => {
    const w = await setup(held(1, 2));
    gone(w);
    w.controller.open(viewed, await w.screen());
    expect(w.controller.getState().rows.map((r) => [r.state, r.text])).toEqual([['kept', FALLBACK_TEXT.burnOff], ['kept', FALLBACK_TEXT.burnOff]]);
    await w.controller.check();
    expect([w.asked.length, w.controller.tick(mint(1), true)]).toEqual([0, false]);
    expect(await w.controller.review()).toEqual({ kind: 'nothing', explanation: FALLBACK_TEXT.burnOff });
  });

  it('an outage after the review, or learned while the gate runs again, burns nothing', async () => {
    const before = await setup(held(1));
    const review = await before.ticked(1);
    gone(before);
    expect(await before.controller.confirm(review, typed(review))).toMatchObject({ kind: 'nothing-burned', explanation: FALLBACK_TEXT.burnOff });

    const during = await setup(held(1));
    const second = await during.ticked(1);
    // The pools read for the review are still held, and would pass the gate.
    during.hooks.onMarket = () => gone(during);
    expect(await during.controller.confirm(second, typed(second))).toMatchObject({ kind: 'nothing-burned', explanation: FALLBACK_TEXT.burnOff });
    expect([before.sent.length, during.sent.length]).toEqual([0, 0]);
  });
});

describe('burning', () => {
  it('burns one token with only its own burn and close: the empty accounts stay unless chosen', async () => {
    const w = await setup({ ...held(1, 2), 7: {}, 8: {} }, { emptiesToo: false });
    const review = await w.ticked(1);
    expect([review.closeFirst, review.maxFeeLamports]).toEqual([null, 55_000n]);
    expect(review.lines).toEqual([BURN_TEXT.fees('0.000055'), BURN_TEXT.confirmation('0.00203928')]);
    expect(await w.controller.confirm(review, typed(review))).toMatchObject({ kind: 'done', receipt: { closedAccounts: 1 } });
    expect(w.sentShape()).toEqual(['1 burn 1 close']);
  });

  it('says what will be destroyed and returned, closes the empty accounts first, then gates again and burns', async () => {
    const w = await setup({ ...held(1), 7: {}, 8: {} });
    const review = await w.ticked(1);
    expect([review.items[0]!.amount, review.rentLamports, review.closeFirst?.accounts.length, review.maxFeeLamports]).toEqual(['5', RENT, 2, 110_000n]);
    expect(review.lines).toEqual([BURN_TEXT.closeFirst(2, '0.00407856', 1), BURN_TEXT.fees('0.00011'), BURN_TEXT.confirmation('0.00203928')]);
    const before = w.asked.length;
    const result = await w.controller.confirm(review, typed(review));
    expect(w.sentShape()).toEqual(['0 burn 2 close', '1 burn 1 close']);
    expect(w.asked.length).toBe(before + 1);
    expect(result).toMatchObject({ kind: 'done', burned: [mint(1)], kept: [], receipt: { closedAccounts: 3, grossReturnedLamports: 3n * RENT } });
    expect(row(w.controller, mint(1)).state).toBe('burned');
  });

  it('a token that turns out to sell when asked again is kept, and reads Sellable', async () => {
    const w = await setup(held(1, 2));
    const review = await w.ticked(1, 2);
    w.sells.add(mint(1)); // within the minute the screen's quotes are kept
    const result = await w.controller.confirm(review, typed(review));
    expect(result).toMatchObject({ kind: 'partial', burned: [mint(2)], kept: [{ mint: mint(1), reason: BURN_TEXT.sellsNow }] });
    expect([w.sentShape(), row(w.controller, mint(1)).state]).toEqual([['1 burn 1 close'], 'sellable']);
    const screen = await w.screen();
    const statuses = classifyChecked(screen.accounts, screen.readings, screen.quotes, w.controller.getState().checks, w.deps.clock.now());
    expect(statuses.holdings.map((h) => [h.mint, h.status])).toContainEqual([mint(1), 'Sellable']);
  });

  it('keeps a token whose balance is not the one that was shown', async () => {
    const w = await setup(held(1));
    const review = await w.ticked(1);
    w.model.state.set(1, { amount: 6_000_000n, mint: mint(1) }); // more arrived (test-input)
    expect(await w.controller.confirm(review, typed(review))).toMatchObject({ kind: 'nothing-burned', kept: [{ mint: mint(1), reason: BURN_TEXT.changed }] });
    expect([w.wallet.calls.length, w.sent.length]).toEqual([0, 0]);
  });

  it('an approval that lapses before the wallet is gated again, and only then is the wallet asked', async () => {
    const w = await setup(held(1), { slowBlockhashes: 1 });
    const review = await w.ticked(1);
    const before = w.asked.length;
    expect(await w.controller.confirm(review, typed(review))).toMatchObject({ kind: 'done' });
    // Jupiter asked once for each of the two gatings; the wallet only for the second.
    expect([w.asked.length - before, w.wallet.calls.length, w.sent.length]).toEqual([2, 1, 1]);
  });

  it('gives up after a second lapse, with the wallet never asked', async () => {
    const w = await setup(held(1), { slowBlockhashes: 2 });
    const review = await w.ticked(1);
    const outcome = await w.controller.confirm(review, typed(review));
    expect([outcome.kind, outcome.explanation]).toEqual(['nothing-burned', `${RUN_TEXT.checkLapsed} ${RUN_TEXT.signAgain}`]);
    expect([w.wallet.calls.length, w.sent.length]).toEqual([0, 0]);
  });

  it('declining the burn request asks once: no retry', async () => {
    const w = await setup(held(1), { wallet: { sign: () => Promise.reject(Object.assign(new Error('User rejected the request.'), { code: 4001 })) } });
    const review = await w.ticked(1);
    expect(await w.controller.confirm(review, typed(review))).toMatchObject({ kind: 'nothing-burned', burned: [] });
    expect([w.wallet.calls.length, w.sent.length, row(w.controller, mint(1)).state]).toEqual([1, 0, 'offered']);
  });

  it('losing the network after the closes still reports them', async () => {
    const w = await setup({ ...held(1), 7: {} });
    const review = await w.ticked(1);
    // The connection drops once the closes are confirmed and reported (test-input).
    let down = false;
    const unsubscribe = w.controller.subscribe((s) => {
      if (s.stage === 'done') down = true;
    });
    const read = w.deps.rpc;
    Object.assign(w.deps, { rpc: async (body: Record<string, unknown>) => (down && body['method'] === 'getTokenAccountsByOwnerV2' ? Promise.reject(new ReadError('network')) : read(body)) });
    const result = await w.controller.confirm(review, typed(review));
    unsubscribe();
    expect([result.kind, result.explanation, result.burned]).toEqual(['nothing-burned', RUN_TEXT.noNetwork, []]);
    expect([w.sentShape(), result.receipt?.closedAccounts]).toEqual([['0 burn 1 close'], 1]);
  });

  it('declining the closes stops there: nothing is gated again and nothing is burned', async () => {
    const w = await setup({ ...held(1), 7: {} }, { wallet: { sign: () => Promise.reject(Object.assign(new Error('User rejected the request.'), { code: 4001 })) } });
    const review = await w.ticked(1);
    const before = w.asked.length;
    const result = await w.controller.confirm(review, typed(review));
    expect([result.kind, result.explanation]).toEqual(['nothing-burned', `${BURN_TEXT.closesUnfinished} ${SIGN_REFUSED.declined} ${RUN_TEXT.signAgain}`]);
    expect([w.asked.length - before, w.wallet.calls.length, w.sent.length]).toEqual([0, 1, 0]);
    expect(await w.controller.confirm(review, typed(review))).toMatchObject({ explanation: BURN_TEXT.reviewAgain });
  });

  it('a declined signature ends the run, though another burn lapsed in the same attempt: the wallet is never asked again (SPEC 9)', async () => {
    const w = await setup(held(1, 2), {
      wallet: { sign: () => Promise.reject(Object.assign(new Error('User rejected the request.'), { code: 4001 })) },
      // More of the second token arrives after it was gated (test-input): its burn is left out, the first goes to the wallet.
      beforeRun: (model) => void model.state.set(2, { amount: 6_000_000n, mint: mint(2) }),
    });
    const review = await w.ticked(1, 2);
    const result = await w.controller.confirm(review, typed(review));
    expect([w.wallet.calls.length, w.sent.length, result.kind]).toEqual([1, 0, 'nothing-burned']);
    expect(result.kept.map((k) => k.mint).sort()).toEqual([mint(1), mint(2)].sort());
  });

  it('declining the burns after the closes went through says nothing more was sent', async () => {
    const w = await setup({ ...held(1), 7: {} }, { wallet: { sign: (inputs, call) => (call === 1 ? signedByOne(inputs) : Promise.reject(Object.assign(new Error('User rejected the request.'), { code: 4001 }))) } });
    const review = await w.ticked(1);
    const result = await w.controller.confirm(review, typed(review));
    expect(result.explanation).toContain('You declined in your wallet. Nothing more was sent.');
    expect(result.explanation).not.toContain('Nothing was sent.');
    expect([w.wallet.calls.length, w.sent.length]).toEqual([2, 1]);
  });
});

describe('what a screen needs of the burn step', () => {
  it('says how far the gate has got, one token at a time, and offers each as it is judged', async () => {
    const w = await setup(held(1, 2, 3));
    w.controller.open(viewed, await w.screen());
    const seen: [number | undefined, number][] = [];
    w.controller.subscribe((s) => seen.push([s.progress?.done, s.rows.filter((r) => r.state === 'offered').length]));
    await w.controller.check();
    expect(seen.filter(([done]) => done !== undefined).map(([done, offered]) => [done, offered])).toEqual([[0, 0], [0, 1], [1, 1], [1, 2], [2, 2], [2, 3], [3, 3]]);
    expect(w.controller.getState().progress).toBeNull();
  });

  it('locks the ticks while a review is being prepared', async () => {
    const w = await setup(held(1, 2));
    w.controller.open(viewed, await w.screen());
    await w.controller.check();
    w.controller.tick(mint(1), true);
    const preparing = w.controller.review();
    expect(w.controller.getState().reviewing).toBe(true);
    expect(w.controller.tick(mint(2), true)).toBe(false);
    w.controller.tickEmpties(true);
    await expect(async () => w.controller.check()).rejects.toThrow();
    const result = await preparing;
    expect([result.kind === 'review' && result.review.items.map((i) => i.mint), w.controller.getState().emptiesTicked, w.controller.getState().reviewing]).toEqual([[mint(1)], false, false]);
  });

  it('counts the wallet requests before the wallet is opened, the closes first among them', async () => {
    const one = await setup(held(1));
    expect((await one.ticked(1)).walletRequests).toBe(1);
    const both = await setup({ ...held(1), 7: {} });
    expect((await both.ticked(1)).walletRequests).toBe(2);
    expect(both.wallet.calls.length).toBe(0);
  });

  it('keeps no tick from before when it is opened again', async () => {
    const w = await setup(held(1));
    w.controller.open(viewed, await w.screen());
    await w.controller.check();
    w.controller.tick(mint(1), true);
    w.controller.open(viewed, await w.screen());
    expect(rows(w.controller).map((r) => r.slice(1))).toEqual([['not-checked', false]]);
    expect(await w.controller.review()).toEqual({ kind: 'nothing', explanation: BURN_TEXT.nothingTicked });
  });
});

describe('a burn the network refuses', () => {
  it('never opens the wallet, says nothing was burned, and gives the token’s reason', async () => {
    const w = await setup({ 1: { amount: 5_000_000n, mint: mint(1), refuses: 11 } });
    const review = await w.ticked(1);
    const result = await w.controller.confirm(review, typed(review));
    expect([result.kind, result.explanation, result.burned, w.wallet.calls.length, w.sent.length]).toEqual(['nothing-burned', BURN_TEXT.nothingBurned, [], 0, 0]);
    expect(result.kept.map((k) => k.mint)).toEqual([mint(1)]);
    expect(result.kept[0]!.reason).not.toBe(RUN_TEXT.nothingToDo);
  });
});

describe('one confirm, and what the chain says afterwards', () => {
  it('cannot be confirmed twice, and reads success from the receipt', async () => {
    const w = await setup(held(1));
    const review = await w.ticked(1);
    const first = w.controller.confirm(review, typed(review));
    await expect(async () => w.controller.confirm(review, typed(review))).rejects.toThrow();
    const result = await first;
    expect((await w.controller.confirm(review, typed(review))).explanation).toBe(BURN_TEXT.reviewAgain);
    // What was destroyed is read from the chain's token balances, which this model does not record (test/receipt.test.ts does).
    expect([w.wallet.calls.length, result.receipt?.status, result.receipt?.headline, result.receipt?.closedAccounts]).toEqual([1, 'complete', RECEIPT_TEXT.headline.complete, 1]);
  });

  it('is settled after a reload in the executor’s own words, with nothing sent again', async () => {
    const w = await setup(held(1));
    const send = w.deps.send;
    // The answer to the send is lost, and then the network cannot be read: what happened is not known.
    Object.assign(w.deps, {
      send: async (body: Record<string, unknown>) => {
        await send(body);
        w.offline.reads = true;
        throw new ReadError('network');
      },
    });
    const review = await w.ticked(1);
    expect((await w.controller.confirm(review, typed(review))).kind).toBe('failed');
    w.offline.reads = false;
    const sent = w.sent.length;
    const report = await w.executor().resume(OWNER);
    expect([report?.explanation, w.sent.length]).toEqual([RUN_TEXT.alreadyClosed(1, 0), sent]);
  });
});
