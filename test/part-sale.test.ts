// R-N3, candidate C: selling what Jupiter takes now. The offer is data; the sale is the existing one, so every check it has must
// still stand for a part. The world is the sale tests' (test/support/sale-world.ts): the real build route, order client, browser check
// and executor over a modelled chain and Jupiter. Nothing is signed by a wallet or sent to a network.
import { describe, expect, it } from 'vitest';

import { SALE_BLOCKED_MESSAGE } from '@client/sale-check';
import type { SaleReview, SaleReviewResult } from '@client/sale-controller';
import type { TabLocks } from '@client/executor';
import { classify } from '@core/classify';
import { SALE_NOT_HERE } from '@core/copy/accounts';
import { RUN_TEXT } from '@core/copy/run';
import { SALE_TEXT } from '@core/copy/sale';
import type { QuoteResult } from '@core/domain';
import type { MarketReading } from '@core/market';
import { parseDecimal } from '@core/money';
import { partSaleOffer } from '@core/part-sale';
import { SOL_MINT } from '@core/sellable';

import { saleWorld } from './support/sale-world';
import { addressFrom, EXT } from './support/token-bytes';

const reviewed = (result: SaleReviewResult): SaleReview => {
  if (result.kind !== 'review') throw new Error(`no review: ${result.explanation}`);
  return result.review;
};
const said = (result: SaleReviewResult) => (result.kind === 'review' ? 'review' : `${result.kind}: ${result.explanation}`);

// ---- the offer ---------------------------------------------------------------------------------------------------------

describe('the offer', () => {
  const MINT = addressFrom(100);
  const account = (over: object = {}) => ({ address: addressFrom(1), mint: MINT, amount: 10_000_000n, decimals: 6, display: null, frozen: false, isNative: false, lamports: 2_039_280n, mintExtensions: [], accountExtensions: [], flags: [], condition: { kind: 'holding' }, ...over }) as never;
  const reading: MarketReading = { marketData: 'read', fetchedAt: 0, token: { name: 'N' as never, symbol: 'EPCT' as never, imageUrl: null, decimals: 6, totalReserveUsd: null, volume24hUsd: null, topPools: [] }, price: { usd: parseDecimal('7'), status: 'current', lastTradeAt: 0 } };
  const holdingWith = (quote: QuoteResult, over: object = {}, mint = MINT) => classify([account({ mint, ...over })], new Map([[mint, reading]]), new Map([[mint, quote]])).holdings[0]!;
  const notAtOnce = (part: object | null, scope: 'atFullSize' | 'atAnySize' = 'atFullSize'): QuoteResult => ({ kind: 'noQuote', scope, part, quotedAt: 0 } as never);
  const part = { amount: 4_300_000n, sellable: 220_000_000n, quotedOut: 222_000_000n };

  it('for a holding that will not sell whole and has a quoted part: that amount, measured against Jupiter’s own quoted output', () => {
    expect(partSaleOffer(holdingWith(notAtOnce(part)))).toEqual({ amount: 4_300_000n, rowQuote: { amount: 4_300_000n, outLamports: 222_000_000n } });
    // An answer kept from before the output was recorded: the figure after fees is the best there is.
    expect(partSaleOffer(holdingWith(notAtOnce({ amount: 4_300_000n, sellable: 220_000_000n })))?.rowQuote.outLamports).toBe(220_000_000n);
  });

  it.each([
    ['no part was quoted', notAtOnce(null)],
    ['it is refused at any size', notAtOnce(part, 'atAnySize')],
    ['it sells whole', { kind: 'ok', sellable: 1n, quotedOut: 1n, priceImpact: null, quotedAt: 0, approximate: false } as QuoteResult],
    ['the part is all of it', notAtOnce({ ...part, amount: 10_000_000n })],
    ['the part is more than there is', notAtOnce({ ...part, amount: 11_000_000n })],
    ['the part is nothing', notAtOnce({ ...part, amount: 0n })],
    ['the part would bring nothing', notAtOnce({ amount: 4_300_000n, sellable: 0n, quotedOut: 0n })],
    ['the quote is still pending', { kind: 'pending' } as QuoteResult],
    ['the quote failed', { kind: 'error', transient: true, code: 'timeout' } as QuoteResult],
  ])('none when %s', (_name, quote) => {
    expect(partSaleOffer(holdingWith(quote))).toBeNull();
  });

  it('none for what the sale path cannot sell: a frozen balance, a transfer hook not verified, wrapped SOL', () => {
    expect(partSaleOffer(holdingWith(notAtOnce(part), { frozen: true }))).toBeNull();
    expect(partSaleOffer(holdingWith(notAtOnce(part), { program: 'token-2022', mintExtensions: [{ kind: 'transferHook', authority: null, programId: addressFrom(77) }] }))).toBeNull();
    expect(partSaleOffer(holdingWith(notAtOnce(part), {}, SOL_MINT))).toBeNull();
  });

  it('does nothing by itself: it reads a holding and returns data, and a sale with no amount is still the whole balance', async () => {
    const w = await saleWorld();
    const review = reviewed(await w.review());
    expect([review.amount, review.emptiesAccount, review.remainder]).toEqual([5_000_000n, true, 0n]);
  });
});

// ---- the review says what share, and what stays -----------------------------------------------------------------------

describe('the review of a part', () => {
  const part = { amount: 2_000_000n, offeredPart: true, rowQuote: { amount: 2_000_000n, outLamports: 400_000n } };

  it('says plainly what share is sold and what stays held, and gives the remainder', async () => {
    const w = await saleWorld({ outOrder: 400_000n });
    const review = reviewed(await w.review(part));
    expect([review.amount, review.remainder, review.emptiesAccount]).toEqual([2_000_000n, 3_000_000n, false]);
    expect(review.lines.slice(0, 3)).toEqual([SALE_TEXT.selling('2', 'TKN'), SALE_TEXT.partOnly('40%', '3', 'TKN'), SALE_TEXT.listed('$4.00')]);
    expect(SALE_TEXT.partOnly('40%', '3', 'TKN')).toBe('That is 40% of what this account holds. The other 3 TKN stays held, unsold.');
  });

  it('rounds the share down, and says "less than 1%" for a sliver', async () => {
    const third = reviewed(await (await saleWorld({ amount: 3_000_000n, outOrder: 300_000n })).review({ amount: 1_000_000n, offeredPart: true }));
    expect(third.lines).toContain(SALE_TEXT.partOnly('33%', '2', 'TKN'));
    const sliver = reviewed(await (await saleWorld({ outOrder: 1_000n })).review({ amount: 4_000n, offeredPart: true }));
    expect(sliver.lines).toContain(SALE_TEXT.partOnly('less than 1%', '4.996', 'TKN'));
  });

  it('a part leaves the account where it is: no close is offered, and the receipt is the chain’s', async () => {
    const w = await saleWorld({ outOrder: 400_000n });
    const result = await w.controller.confirm(w.viewed, reviewed(await w.review(part)));
    expect(result).toMatchObject({ kind: 'sold', soldAmount: 2_000_000n, closeOffer: null, lines: [] });
  });

  it('a whole-balance sale has no such line, and a partial one a user chose has it too', async () => {
    expect(reviewed(await (await saleWorld()).review()).lines.join(' ')).not.toContain('stays held');
    expect(reviewed(await (await saleWorld()).review({ amount: 1_000_000n })).lines.join(' ')).toContain('stays held');
  });
});

// ---- every check the sale has, for a part ------------------------------------------------------------------------------

describe('every sale check still applies to a part', () => {
  const part = { amount: 2_000_000n, offeredPart: true, rowQuote: { amount: 2_000_000n, outLamports: 400_000n } };
  const HOOK = addressFrom(77);

  it.each([
    ['CPI Guard on the account', { token2022: { account: [EXT.cpiGuard(true)] } }, SALE_NOT_HERE.cpiGuard],
    ['a transfer hook that is not verified', { token2022: { mint: [EXT.transferHook(HOOK)] } }, SALE_NOT_HERE.transferHook],
    ['a balance outside the associated account', { elsewhere: true }, SALE_TEXT.notMainAccount],
    ['too little SOL for the temporary account', { balance: 2_000_000n }, expect.stringMatching(/^Add at least [\d.]+ SOL/)],
  ] as const)('%s: not offered, nothing asked of Jupiter', async (_, options, reason) => {
    const w = await saleWorld(options);
    expect(await w.review(part)).toMatchObject({ kind: 'not-offered', explanation: reason });
    expect([w.asked.order, w.asked.build]).toEqual([0, 0]);
  });

  it('a route that sells another amount, or a lookup table that holds something else, is blocked before the wallet, twice tried', async () => {
    const wrongAmount = await saleWorld({ outOrder: 400_000n });
    wrongAmount.knobs.alter = ((body: { swapInstruction: { data: string } }) => {
      const data = Buffer.from(body.swapInstruction.data, 'base64');
      data.set([1, 0, 0, 0, 0, 0, 0, 0], 9);
      return { ...body, swapInstruction: { ...body.swapInstruction, data: data.toString('base64') } };
    }) as never;
    expect(said(await wrongAmount.review(part))).toBe(`not-sold: ${SALE_BLOCKED_MESSAGE}`);
    expect([wrongAmount.asked.order, wrongAmount.asked.build, wrongAmount.wallet.calls.length]).toEqual([2, 2, 0]);
    const table = await saleWorld({ outOrder: 400_000n });
    table.knobs.table = (list) => [...list.slice(0, 4), addressFrom(999)];
    expect(said(await table.review(part))).toBe(`not-sold: ${SALE_BLOCKED_MESSAGE}`);
    expect(table.wallet.calls.length).toBe(0);
  });

  it('the minimum out: a route paying more than a point under its quote is not offered', async () => {
    const w = await saleWorld({ outOrder: 400_000n, outBuild: 395_999n });
    expect(said(await w.review(part))).toBe(`not-sold: ${SALE_TEXT.routeShort}`);
    expect(reviewed(await (await saleWorld({ outOrder: 400_000n, outBuild: 396_000n })).review(part)).minimumLamports).toBe(392_040n);
  });

  it('price moved: more than a point under what the offer showed needs a second click; a better price asks nothing', async () => {
    const moved = reviewed(await (await saleWorld({ outOrder: 390_000n })).review(part));
    expect(moved.confirmMoved).toBe(SALE_TEXT.priceMoved('0.0004', '0.00039'));
    const w = await saleWorld({ outOrder: 390_000n });
    const review = reviewed(await w.review(part));
    expect(await w.controller.confirm(w.viewed, review)).toMatchObject({ kind: 'not-signed', explanation: SALE_TEXT.confirmFirst });
    expect(reviewed(await (await saleWorld({ outOrder: 410_000n })).review(part)).confirmMoved).toBeNull();
  });

  it('above 5% impact the second confirmation is required, as for any sale', async () => {
    const w = await saleWorld({ outOrder: 400_000n, orderImpact: -6, buildImpact: '0.0601' });
    const review = reviewed(await w.review(part));
    expect(review.confirmImpact).toMatch(/^Jupiter puts the price impact at 6\.01%/);
    expect(await w.controller.confirm(w.viewed, review)).toMatchObject({ kind: 'not-signed', explanation: SALE_TEXT.confirmFirst });
    expect(w.wallet.calls.length).toBe(0);
  });

  it('a second sale from another tab is refused by the lock, before its wallet opens', async () => {
    const held = new Set<string>();
    const locks: TabLocks = {
      async tryHold(name, work, busy) {
        if (held.has(name)) return busy();
        held.add(name);
        try {
          return await work();
        } finally {
          held.delete(name);
        }
      },
    };
    const w = await saleWorld({ tabLocks: locks, outOrder: 400_000n });
    const review = reviewed(await w.review(part));
    held.add(`net-worthless.sale.${w.viewed.address}`);
    expect(await w.controller.confirm(w.viewed, review)).toMatchObject({ kind: 'not-signed', explanation: RUN_TEXT.saleElsewhere });
    expect([w.wallet.calls.length, w.sent.length]).toEqual([0, 0]);
  });
});

// ---- the part is gone --------------------------------------------------------------------------------------------------

describe('when the fresh quote no longer covers the part', () => {
  const part = { amount: 2_000_000n, offeredPart: true, rowQuote: { amount: 2_000_000n, outLamports: 400_000n } };

  it.each(['order', 'build'] as const)('at the %s: refused in one plain sentence, nothing built, nothing smaller tried', async (where) => {
    for (const answer of ['Insufficient liquidity', 'Failed to get quotes']) {
      const w = await saleWorld({ outOrder: 400_000n });
      w.knobs[where] = answer as never;
      expect(said(await w.review(part)), `${where} ${answer}`).toBe(`not-sold: ${SALE_TEXT.partGone}`);
      expect([w.wallet.calls.length, w.asked.order]).toEqual([0, 1]);
    }
    expect(SALE_TEXT.partGone).toBe('Jupiter no longer takes this part at once, so nothing was built. Check again for a new offer.');
  });

  it('a sale the user chose themselves keeps the existing sentences', async () => {
    const w = await saleWorld();
    w.knobs.order = 'Insufficient liquidity';
    expect(said(await w.review({ amount: 2_000_000n }))).toBe(`not-sold: ${SALE_TEXT.notAllAtOnce}`);
  });

  it('Jupiter being unreachable is not "the part is gone"', async () => {
    const w = await saleWorld();
    w.knobs.order = 'down';
    expect(said(await w.review(part))).toBe(`not-sold: ${SALE_TEXT.quoteFailed}`);
  });
});
