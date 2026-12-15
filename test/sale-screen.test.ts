// Step 5: selling as the sheet has it. The sale controller, the executor, the order client, the browser's own check and the wallet
// session are the real ones (test/support/sale-world.ts); the chain and Jupiter are modelled. The wallet is a double: nothing is
// signed by a real key and nothing leaves the machine.
import { describe, expect, it } from 'vitest';

import { saleNoticesOf } from '@client/close-notices';
import { SALE_BLOCKED_MESSAGE } from '@client/sale-check';
import type { SaleStage } from '@client/sale-controller';
import { createSaleScreen, type SaleScreenState } from '@client/sale-screen';
import { SIGN_REFUSED } from '@core/copy/wallet';
import { RECEIPT_TEXT } from '@core/copy/run';
import { SALE_TEXT } from '@core/copy/sale';
import { classify } from '@core/classify';
import type { QuoteResult } from '@core/domain';
import type { MarketReading } from '@core/market';
import { parseDecimal } from '@core/money';
import { saleOffer } from '@core/part-sale';
import { SOL_MINT } from '@core/sellable';

import { saleWorld } from './support/sale-world';
import { addressFrom } from './support/token-bytes';

/** The screen over a sale world, with timers the test turns by hand. */
async function screenOf(options: Parameters<typeof saleWorld>[0] = {}) {
  const w = await saleWorld(options);
  const timers: { at: number; act: () => void; live: boolean }[] = [];
  const stages: SaleStage[] = [];
  const screen = createSaleScreen({
    controller: {
      review: (viewed, request, onStage) => w.controller.review(viewed, request, (stage) => (stages.push(stage), onStage?.(stage))),
      confirm: (viewed, review, accepted, onStage) => w.controller.confirm(viewed, review, accepted, (stage) => (stages.push(stage), onStage?.(stage))),
    },
    executor: w.executor,
    clock: w.deps.clock,
    timer: (act, ms) => {
      const timer = { at: w.deps.clock.now() + ms, act, live: true };
      timers.push(timer);
      return () => void (timer.live = false);
    },
  });
  const open = (over: Partial<Parameters<typeof screen.open>[1]> = {}) => screen.open(w.viewed, { holding: w.holding(), rowQuote: null, ...over });
  /** Time passes: the clock, and every timer that has come due. */
  const advance = (ms: number) => {
    w.pass(ms);
    for (const timer of timers) {
      if (!timer.live || timer.at > w.deps.clock.now()) continue;
      timer.live = false;
      timer.act();
    }
  };
  const phases: SaleScreenState['phase'][] = [];
  screen.subscribe((s) => phases.push(s.phase));
  return { w, screen, open, advance, stages, phases, timers };
}

describe('a new review starts with nothing agreed', () => {
  it('no second confirmation is given, and a price that asks none still needs no tick', async () => {
    const t = await screenOf();
    await t.open();
    const s = t.screen.getState();
    expect([s.phase, s.accepted, s.expired, s.notice]).toEqual(['review', { impact: false, moved: false }, false, null]);
    // The slippage starts at 1 %, the setting the engine defaults to.
    expect([s.slippageBps, s.review?.slippageBps]).toEqual([100, 100]);
  });

  it('shows the stages a review really has, in order, and the second try when the first check fails', async () => {
    const t = await screenOf();
    await t.open();
    expect(t.stages.map((s) => `${s.step}${s.attempt}`)).toEqual(['account1', 'quote1', 'build1', 'check1']);
    // A build that is wrong once: the second try is made from a new quote, and said to be the second.
    const again = await screenOf();
    let altered = false;
    again.w.knobs.alter = (body) => {
      if (altered) return body;
      altered = true;
      const data = Buffer.from(body.swapInstruction.data, 'base64');
      data.set([1, 0, 0, 0, 0, 0, 0, 0], 9);
      return { ...body, swapInstruction: { ...body.swapInstruction, data: data.toString('base64') } };
    };
    await again.open();
    expect(again.stages.map((s) => `${s.step}${s.attempt}`)).toEqual(['account1', 'quote1', 'build1', 'check1', 'quote2', 'build2', 'check2']);
    expect(again.screen.getState().phase).toBe('review');
  });
});

describe('the two second confirmations', () => {
  it('above 5 % impact the wallet is not asked until it is ticked; a tick is for that review alone', async () => {
    const t = await screenOf({ orderImpact: -6, buildImpact: '0.0601' });
    await t.open();
    const first = t.screen.getState().review!;
    expect(first.confirmImpact).toBe(SALE_TEXT.confirmImpact('6.01', '0.000063943'));
    await t.screen.confirm();
    expect([t.screen.getState().phase, t.w.wallet.calls.length]).toEqual(['review', 0]);
    t.screen.accept('impact', true);
    expect(t.screen.getState().accepted).toEqual({ impact: true, moved: false });
    // Another slippage is another quote, another transaction and another review object: nothing ticked carries over.
    await t.screen.setSlippage(300);
    const second = t.screen.getState();
    expect(second.review).not.toBe(first);
    expect(second.accepted).toEqual({ impact: false, moved: false });
    await t.screen.confirm();
    expect(t.w.wallet.calls.length).toBe(0);
    t.screen.accept('impact', true);
    await t.screen.confirm();
    expect([t.screen.getState().phase, t.screen.getState().result?.kind, t.w.wallet.calls.length]).toEqual(['finished', 'sold', 1]);
  });

  it('a price that moved needs its own tick, and both are needed when both apply; a tick the review does not call for is ignored', async () => {
    const t = await screenOf({ orderImpact: -6, buildImpact: '0.0601' });
    // The row showed 1.2 SOL for what Jupiter now offers 1 SOL for.
    await t.open({ rowQuote: { amount: 5_000_000n, outLamports: 1_200_000n } });
    const { review } = t.screen.getState();
    expect([review?.confirmImpact === null, review?.confirmMoved === null]).toEqual([false, false]);
    t.screen.accept('impact', true);
    await t.screen.confirm();
    expect(t.w.wallet.calls.length).toBe(0);
    t.screen.accept('moved', true);
    await t.screen.confirm();
    expect([t.screen.getState().result?.kind, t.w.wallet.calls.length]).toEqual(['sold', 1]);
    const plain = await screenOf();
    await plain.open();
    plain.screen.accept('impact', true);
    plain.screen.accept('moved', true);
    expect(plain.screen.getState().accepted).toEqual({ impact: false, moved: false });
  });
});

describe('a review has a time', () => {
  it('is marked expired when the time comes, is not signed then, and a new review replaces it', async () => {
    const t = await screenOf();
    await t.open();
    const old = t.screen.getState().review!;
    t.advance(44_000);
    expect(t.screen.getState().expired).toBe(false);
    t.advance(1_000);
    expect(t.screen.getState().expired).toBe(true);
    await t.screen.confirm();
    // Pressing sell on an old review makes a new one and signs nothing.
    const now = t.screen.getState();
    expect([now.phase, now.review === old, now.expired, t.w.wallet.calls.length, t.w.sent.length]).toEqual(['review', false, false, 0, 0]);
  });

  it('a review that grows old inside the controller is made again and shown with its reason, never signed', async () => {
    const t = await screenOf();
    await t.open();
    const old = t.screen.getState().review!;
    // The clock moves without the timer firing (a page asleep): the controller still refuses the old quote.
    t.w.pass(46_000);
    t.w.knobs.outOrder = 1_100_000n;
    t.w.knobs.outBuild = 1_100_000n;
    await t.screen.confirm();
    // `expired` was not yet set, so the controller is the one that refused it.
    const s = t.screen.getState();
    expect([s.phase, s.review === old, s.review?.expectedLamports, s.notice, t.w.wallet.calls.length]).toEqual(['review', false, 1_100_000n, SALE_TEXT.outOfDate, 0]);
    expect(s.accepted).toEqual({ impact: false, moved: false });
  });
});

describe('a part, which Jupiter named', () => {
  it('is sold as that part, with its share and what stays, and the offer comes from Jupiter’s quote only', async () => {
    const t = await screenOf();
    await t.open({ amount: 2_000_000n, offeredPart: true });
    const { review } = t.screen.getState();
    expect([review?.amount, review?.emptiesAccount, review?.remainder]).toEqual([2_000_000n, false, 3_000_000n]);
    expect(review?.partNote).toBe(SALE_TEXT.partOnly('40%', '3', 'TKN'));
    t.screen.accept('moved', true);
    await t.screen.confirm();
    // Nothing of the rest is sold, and no close is offered for an account that still holds tokens.
    expect(t.screen.getState().result).toMatchObject({ kind: 'sold', soldAmount: 2_000_000n, closeOffer: null });
  });

  it('is offered by the row only where Jupiter quoted a part, and a whole one where it quoted the whole', () => {
    const MINT = addressFrom(100);
    const account = (over: object = {}) => ({ address: addressFrom(1), mint: MINT, amount: 10_000_000n, decimals: 6, display: null, frozen: false, isNative: false, lamports: 2_039_280n, mintExtensions: [], accountExtensions: [], flags: [], condition: { kind: 'holding' }, ...over }) as never;
    const reading: MarketReading = { marketData: 'read', fetchedAt: 0, token: { name: 'N' as never, symbol: 'EPCT' as never, imageUrl: null, decimals: 6, totalReserveUsd: null, volume24hUsd: null, topPools: [] }, price: { usd: parseDecimal('7'), status: 'current', lastTradeAt: 0 } };
    const holdingWith = (quote: QuoteResult, over: object = {}, mint = MINT) => classify([account({ mint, ...over })], new Map([[mint, reading]]), new Map([[mint, quote]])).holdings[0]!;
    const ok = { kind: 'ok', sellable: 900_000n, quotedOut: 1_000_000n, priceImpact: null, quotedAt: 0, approximate: false } as QuoteResult;
    const part = { kind: 'noQuote', scope: 'atFullSize', quotedAt: 0, part: { amount: 4_300_000n, sellable: 220_000n, quotedOut: 222_000n } } as never;
    expect(saleOffer(holdingWith(ok))).toEqual({ kind: 'whole', rowQuote: { amount: 10_000_000n, outLamports: 1_000_000n } });
    expect(saleOffer(holdingWith(part))).toEqual({ kind: 'part', amount: 4_300_000n, rowQuote: { amount: 4_300_000n, outLamports: 222_000n } });
    // Never where nothing was quoted, for wrapped SOL, or for a token this app does not sell from here.
    const none = { kind: 'noQuote', scope: 'atAnySize', part: null, quotedAt: 0 } as never;
    expect(saleOffer(holdingWith(none))).toBeNull();
    expect(saleOffer(holdingWith(ok, {}, SOL_MINT))).toBeNull();
    expect(saleOffer(holdingWith(ok, { frozen: true }))).toBeNull();
    expect(saleOffer(holdingWith({ kind: 'pending' }))).toBeNull();
  });
});

describe('one sale, once', () => {
  it('a second press while the first is under way signs nothing more', async () => {
    const t = await screenOf();
    await t.open();
    await Promise.all([t.screen.confirm(), t.screen.confirm(), t.screen.confirm()]);
    expect([t.w.wallet.calls.length, t.w.sent.length, t.screen.getState().result?.kind]).toEqual([1, 1, 'sold']);
    // A finished sale is not confirmed again.
    await t.screen.confirm();
    expect(t.w.wallet.calls.length).toBe(1);
  });

  it('a sale that was declined is final: nothing was sent, and nothing asks the wallet again', async () => {
    const t = await screenOf({ wallet: { sign: () => Promise.reject(Object.assign(new Error('User rejected the request.'), { code: 4001 })) } });
    await t.open();
    await t.screen.confirm();
    const s = t.screen.getState();
    expect([s.phase, s.result?.kind, s.result?.outcome, s.result?.explanation, t.w.wallet.calls.length, t.w.sent.length]).toEqual(['finished', 'not-signed', 'not-signed', SIGN_REFUSED.declined, 1, 0]);
    await t.screen.confirm();
    await t.screen.confirm();
    expect(t.w.wallet.calls.length).toBe(1);
    expect(saleNoticesOf(s.result!)).toEqual([{ tone: 'care', outcome: 'not-signed', text: SIGN_REFUSED.declined }]);
  });

  it('is held by the page while the wallet is being asked, and not after', async () => {
    const t = await screenOf();
    await t.open();
    expect(t.screen.unsettled()).toBe(false);
    const run = t.screen.confirm();
    expect(t.screen.unsettled()).toBe(true);
    await run;
    expect(t.screen.unsettled()).toBe(false);
  });

  it('closing the sheet keeps nothing: opening it again is a new review with nothing ticked', async () => {
    const t = await screenOf({ orderImpact: -6, buildImpact: '0.0601' });
    await t.open();
    t.screen.accept('impact', true);
    t.screen.reset();
    expect(t.screen.getState().phase).toBe('idle');
    await t.open();
    expect(t.screen.getState().accepted).toEqual({ impact: false, moved: false });
  });
});

describe('what stops a sale before the wallet', () => {
  it('two failed independent checks block it, with what each found, and nothing weaker follows', async () => {
    const t = await screenOf();
    t.w.knobs.table = (list) => [...list.slice(0, 4), 'x'.repeat(32)];
    await t.open();
    const s = t.screen.getState();
    expect(s.phase).toBe('refused');
    expect(s.refused).toMatchObject({ kind: 'not-sold', explanation: SALE_BLOCKED_MESSAGE });
    expect(s.refused?.kind === 'not-sold' ? s.refused.attempts : []).toHaveLength(2);
    expect([t.w.asked.order, t.w.asked.build, t.w.wallet.calls.length]).toEqual([2, 2, 0]);
    await t.screen.confirm();
    expect(t.w.wallet.calls.length).toBe(0);
  });

  it('a wallet short of SOL is told so, with closing its empty accounts offered and nothing closed', async () => {
    const t = await screenOf({ balance: 2_000_000n, empties: 3 });
    await t.open();
    const s = t.screen.getState();
    expect(s.phase).toBe('refused');
    expect(s.refused).toMatchObject({ kind: 'not-offered', closeFirst: { rentLamports: 6_117_840n } });
    expect([t.w.asked.build, t.w.wallet.calls.length, t.w.sent.length]).toEqual([0, 0, 0]);
  });

  it('no quote now, and a part that Jupiter no longer takes, are said as that', async () => {
    const none = await screenOf();
    none.w.knobs.order = 'Failed to get quotes';
    await none.open();
    expect(none.screen.getState().refused?.explanation).toBe(SALE_TEXT.noQuote);
    const part = await screenOf();
    part.w.knobs.order = 'Insufficient liquidity';
    await part.open({ amount: 2_000_000n, offeredPart: true });
    expect(part.screen.getState().refused?.explanation).toBe(SALE_TEXT.partGone);
  });
});

describe('what a sale came to', () => {
  it('the receipt is the chain’s account: complete, with what was paid; the emptied account is offered, not closed', async () => {
    const t = await screenOf();
    await t.open();
    await t.screen.confirm();
    const result = t.screen.getState().result!;
    expect(result).toMatchObject({ kind: 'sold', outcome: 'confirmed', receivedLamports: 1_000_000n, soldAmount: 5_000_000n, closeOffer: { account: t.w.account, rentLamports: 2_039_280n } });
    expect(result.receipt).toMatchObject({ status: 'complete', headline: RECEIPT_TEXT.headline.complete, closedAccounts: 0, undone: [] });
    expect(result.receipt?.transactions[0]).toMatchObject({ standing: 'landed', quoted: { lamports: 1_000_000n, minimumLamports: 990_000n }, received: { lamports: 1_000_000n } });
    expect(saleNoticesOf(result)).toEqual([{ tone: 'good', outcome: 'confirmed', text: SALE_TEXT.sold('0.001') }]);
    expect(t.w.sent).toHaveLength(1);
  });

  it('a sale that paid less than it was quoted, within what it could not go under, is told as it landed', async () => {
    const t = await screenOf();
    await t.open();
    t.w.knobs.paid = 995_000n;
    await t.screen.confirm();
    const tx = t.screen.getState().result?.receipt?.transactions[0];
    expect(tx?.received?.lamports).toBe(995_000n);
    expect(tx?.quoted).toEqual({ lamports: 1_000_000n, minimumLamports: 990_000n });
  });

  it('a sale whose fate cannot be learned is titled by what the network said, never as landed or as failed', async () => {
    const t = await screenOf({ dropped: true });
    await t.open();
    const run = t.screen.confirm();
    // The time passes that the network is given to show it.
    for (let i = 0; i < 400 && t.screen.getState().phase === 'running'; i += 1) {
      await Promise.resolve();
      t.advance(5_000);
    }
    await run;
    const result = t.screen.getState().result!;
    expect(result.kind).toBe('unknown');
    expect(result.outcome === 'expired' || result.outcome === 'unresolved').toBe(true);
    expect(result.explanation).not.toBe(SALE_TEXT.sold('0.001'));
    expect(saleNoticesOf(result)[0]).toMatchObject({ tone: 'care', outcome: result.outcome });
  });
});
