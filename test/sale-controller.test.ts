// R4.3: sell one token. The server build route, the order client, the browser's own check and the executor are the real ones; the
// chain and Jupiter are modelled in test/support/sale-world.ts (test-input). Nothing is signed by a wallet or sent to a network.
import { describe, expect, it } from 'vitest';

import { SALE_BLOCKED_MESSAGE } from '@client/sale-check';
import type { SaleReview, SaleReviewResult } from '@client/sale-controller';
import type { TabLocks } from '@client/executor';
import { SALE_NOT_HERE } from '@core/copy/accounts';
import { RECEIPT_TEXT, RUN_TEXT } from '@core/copy/run';
import { SALE_TEXT } from '@core/copy/sale';
import { RECORD_KEY } from '@core/run-record';
import { parseDecimal } from '@core/money';
import { lostToImpact, needsImpactConfirmation, priceLoss } from '@core/price-impact';
import { agreedMinimumFor, decodeTransaction, fromBase64, minimumReceivedFor, routeArgumentsOf } from '@core/solana';

import { MINT, saleWorld } from './support/sale-world';
import { addressFrom, EXT, mintBytes, TOKEN_2022 } from './support/token-bytes';

function reviewed(result: SaleReviewResult): SaleReview {
  if (result.kind !== 'review') throw new Error(`no review: ${result.explanation}`);
  return result.review;
}
const said = (result: SaleReviewResult) => (result.kind === 'review' ? 'review' : `${result.kind}: ${result.explanation}`);

describe('price impact (SPEC 4.6; units verified live)', () => {
  const loss = (order: string | null, build: string) => priceLoss(order === null ? null : parseDecimal(order), build)?.toFixed() ?? null;

  it('takes the worse of the two endpoints, which write a loss with opposite signs', () => {
    expect([loss('-0.02', '0.01'), loss('-0.01', '0.02'), loss('0.004', '0')]).toEqual(['0.02', '0.02', '0']);
  });

  it('is unknown, and so needs confirming, when it cannot be read as a loss', () => {
    // A missing quote figure; a build figure that is negative, total, or not a number: the unit would not be what was established.
    for (const [order, build] of [[null, '0.01'], ['-0.01', '-0.01'], ['-0.01', '1'], ['-0.01', 'NaN'], ['-1', '0.1']] as const) {
      expect([loss(order, build), needsImpactConfirmation(priceLoss(order === null ? null : parseDecimal(order), build))], `${order} ${build}`).toEqual([null, true]);
    }
  });

  it('needs it just over 5 %, not at or under; the amount is output x i / (1 - i), half-up', () => {
    const needs = (i: string) => needsImpactConfirmation(parseDecimal(i));
    expect([needs('0.0499'), needs('0.05'), needs('0.0501')]).toEqual([false, false, true]);
    expect([lostToImpact(1_000_000n, parseDecimal('0.2')), lostToImpact(1n, parseDecimal('0.6'))]).toEqual([250_000n, 2n]);
  });
});

describe('what is reviewed', () => {
  it('shows what the checked transaction itself says, beside what CoinGecko lists', async () => {
    const w = await saleWorld({ outOrder: 1_000_000n });
    const review = reviewed(await w.review());
    expect([review.expectedLamports, review.minimumLamports, review.slippageBps, review.emptiesAccount]).toEqual([1_000_000n, 990_000n, 100, true]);
    expect(review.lines).toEqual([
      SALE_TEXT.selling('5', 'TKN'),
      SALE_TEXT.listed('$10.00'),
      SALE_TEXT.expected('0.001', '$0.10'),
      SALE_TEXT.atLeast('0.00099', '1'),
      SALE_TEXT.impact('0.5'),
      expect.stringMatching(/^Network fee: about [\d.]+ SOL, and never more than 0\.000505 SOL\.$/),
      // From the attribution constants (src/core/constants.ts).
      'Route: 1 step. Swap routing by Metis \u00b7 Powered by Jupiter.',
      expect.stringMatching(/^Quoted at \d\d:\d\d:\d\d UTC\. Quotes move\./),
    ]);
    expect([review.confirmImpact, review.confirmMoved, w.wallet.calls.length]).toEqual([null, null, 0]);
  });

  it('above 5 % impact the second confirmation is required, and nothing is signed without it', async () => {
    const w = await saleWorld({ orderImpact: -6, buildImpact: '0.0601' });
    const review = reviewed(await w.review());
    // 1,000,000 x 0.0601 / 0.9399 = 63,943 lamports.
    expect(review.confirmImpact).toBe(SALE_TEXT.confirmImpact('6.01', '0.000063943'));
    expect(await w.controller.confirm(w.viewed, review)).toMatchObject({ kind: 'not-signed', explanation: SALE_TEXT.confirmFirst });
    expect(w.wallet.calls.length).toBe(0);
    expect(await w.controller.confirm(w.viewed, review, { impact: true })).toMatchObject({ kind: 'sold' });
  });

  it('just under 5 % asks nothing; a figure that cannot be read asks, and says it could not be measured', async () => {
    expect(reviewed(await (await saleWorld({ orderImpact: -4.99, buildImpact: '0.0499' })).review()).confirmImpact).toBeNull();
    const w = await saleWorld({ buildImpact: '-0.002' });
    const review = reviewed(await w.review());
    expect([review.priceLoss, review.confirmImpact]).toEqual([null, SALE_TEXT.confirmImpactUnknown]);
    expect(review.lines).toContain(SALE_TEXT.impactUnknown);
    // Fail closed: an impact that cannot be measured is held to the same second confirmation as one above 5 %.
    expect(await w.controller.confirm(w.viewed, review)).toMatchObject({ kind: 'not-signed', explanation: SALE_TEXT.confirmFirst });
    expect(await w.controller.confirm(w.viewed, review, { moved: true })).toMatchObject({ kind: 'not-signed', explanation: SALE_TEXT.confirmFirst });
    expect(w.wallet.calls.length).toBe(0);
    expect(await w.controller.confirm(w.viewed, review, { impact: true })).toMatchObject({ kind: 'sold' });
  });

});

describe('the one-point rules', () => {
  const row = { amount: 5_000_000n, outLamports: 1_000_000n };

  it('the agreed minimum: the own quote less 1 point, less the slippage setting', () => {
    // The live BONK sale: the route quoted 10,307,911,558 at 1 % slippage and enforced 10,204,832,442.
    expect(minimumReceivedFor(10_307_911_558n, 100n)).toBe(10_204_832_442n);
    expect([agreedMinimumFor(10_307_911_558n, 100n), agreedMinimumFor(1_000_000n, 100n)]).toEqual([10_102_784_117n, 980_100n]);
  });

  it('price moved against the seller by more than 1 point needs a second click', async () => {
    const w = await saleWorld({ outOrder: 989_999n });
    const review = reviewed(await w.review({ rowQuote: row }));
    expect(review.confirmMoved).toBe(SALE_TEXT.priceMoved('0.001', '0.000989999'));
    expect(await w.controller.confirm(w.viewed, review)).toMatchObject({ explanation: SALE_TEXT.confirmFirst });
    expect(await w.controller.confirm(w.viewed, review, { moved: true })).toMatchObject({ kind: 'sold' });
  });

  it('exactly 1 point, or a better price, asks nothing', async () => {
    for (const outOrder of [990_000n, 1_200_000n]) expect(reviewed(await (await saleWorld({ outOrder })).review({ rowQuote: row })).confirmMoved, String(outOrder)).toBeNull();
  });

  it('measures what the built route pays as well as the quote', async () => {
    // The quote is 0.5 points down; the route pays a further 0.7 under it: 1.2 points under what was seen.
    const review = reviewed(await (await saleWorld({ outOrder: 995_000n, outBuild: 988_000n })).review({ rowQuote: row }));
    expect(review.confirmMoved).toBe(SALE_TEXT.priceMoved('0.001', '0.000988'));
  });

  it('is measured per unit for a part of the row\u2019s amount', async () => {
    const part = { rowQuote: row, amount: 2_000_000n };
    expect(reviewed(await (await saleWorld({ outOrder: 400_000n })).review(part)).confirmMoved).toBeNull();
    expect(reviewed(await (await saleWorld({ outOrder: 390_000n })).review(part)).confirmMoved).toBe(SALE_TEXT.priceMoved('0.0004', '0.00039'));
  });

  it('a review made again is measured against what was last shown, not against the row', async () => {
    const w = await saleWorld({ outOrder: 995_000n });
    const first = reviewed(await w.review({ rowQuote: row }));
    expect(first.confirmMoved).toBeNull();
    w.knobs.outOrder = 984_000n; // 1.6 points under the row, 1.1 under what was last shown
    w.knobs.outBuild = 984_000n;
    w.pass(45_000);
    expect(await w.controller.confirm(w.viewed, first)).toMatchObject({ kind: 'review-again', review: { confirmMoved: SALE_TEXT.priceMoved('0.000995', '0.000984') } });
  });

  it('a route paying more than 1 point under the quote is not offered; exactly 1 point is', async () => {
    expect(said(await (await saleWorld({ outOrder: 1_000_000n, outBuild: 989_999n })).review())).toBe(`not-sold: ${SALE_TEXT.routeShort}`);
    expect(reviewed(await (await saleWorld({ outOrder: 1_000_000n, outBuild: 990_000n })).review()).minimumLamports).toBe(980_100n);
  });
});

describe('never built from an old answer', () => {
  it('Jupiter failing after a good quote: no earlier answer stands in', async () => {
    const w = await saleWorld();
    reviewed(await w.review());
    w.knobs.order = 'down';
    const before = w.asked.build;
    expect(said(await w.review())).toBe(`not-sold: ${SALE_TEXT.quoteFailed}`);
    expect(w.asked.build).toBe(before);
  });

  it('a quote that has become "Insufficient liquidity", at the quote or at the build, is not sold and says why', async () => {
    for (const where of ['order', 'build'] as const) {
      const w = await saleWorld();
      w.knobs[where] = 'Insufficient liquidity';
      expect(said(await w.review()), where).toBe(`not-sold: ${SALE_TEXT.notAllAtOnce}`);
      expect(w.wallet.calls.length).toBe(0);
    }
    const w = await saleWorld();
    w.knobs.build = 'Failed to get quotes';
    expect(said(await w.review())).toBe(`not-sold: ${SALE_TEXT.noQuote}`);
  });

  it('a review grown old is made again and shown again, never signed', async () => {
    const w = await saleWorld();
    const review = reviewed(await w.review());
    w.knobs.outOrder = 1_100_000n;
    w.knobs.outBuild = 1_100_000n;
    w.pass(45_000);
    const result = await w.controller.confirm(w.viewed, review);
    expect(result).toMatchObject({ kind: 'review-again', explanation: SALE_TEXT.outOfDate, review: { expectedLamports: 1_100_000n } });
    expect([w.wallet.calls.length, w.sent.length]).toEqual([0, 0]);
  });
});

describe('a build that is not what was asked is refused before the wallet', () => {
  const alterRoute = (offset: number, bytes: number[]) => (body: { swapInstruction: { data: string } }) => {
    const data = Buffer.from(body.swapInstruction.data, 'base64');
    data.set(bytes, offset);
    return { ...body, swapInstruction: { ...body.swapInstruction, data: data.toString('base64') } };
  };

  it.each([
    ['sells another amount', alterRoute(9, [1, 0, 0, 0, 0, 0, 0, 0])],
    ['allows more slippage than the setting', alterRoute(25, [44, 1])],
    ['takes a platform fee', alterRoute(27, [50, 0])],
  ])('a route that %s', async (_, alter) => {
    const w = await saleWorld();
    w.knobs.alter = alter as never;
    expect(said(await w.review())).toBe(`not-sold: ${SALE_BLOCKED_MESSAGE}`);
    // Tried twice, each from a new quote and a new build; the wallet is never asked.
    expect([w.asked.order, w.asked.build, w.wallet.calls.length]).toEqual([2, 2, 0]);
  });

  it('a lookup table that on the chain holds something else', async () => {
    const w = await saleWorld();
    w.knobs.table = (list) => [...list.slice(0, 4), addressFrom(999)];
    expect(said(await w.review())).toBe(`not-sold: ${SALE_BLOCKED_MESSAGE}`);
    expect(w.wallet.calls.length).toBe(0);
  });
});

describe('not offered here, and never built', () => {
  const HOOK = addressFrom(77);
  it.each([
    ['CPI Guard on the account', { token2022: { account: [EXT.cpiGuard(true)] } }, SALE_NOT_HERE.cpiGuard],
    ['a transfer hook that is not verified', { token2022: { mint: [EXT.transferHook(HOOK)] } }, SALE_NOT_HERE.transferHook],
    ['a balance outside the associated account', { elsewhere: true }, SALE_TEXT.notMainAccount],
    ['too little SOL for the temporary account', { balance: 2_000_000n }, expect.stringMatching(/^Add at least [\d.]+ SOL/)],
  ] as const)('%s', async (_, options, reason) => {
    const w = await saleWorld(options);
    expect(await w.review()).toMatchObject({ kind: 'not-offered', explanation: reason });
    expect([w.asked.order, w.asked.build]).toEqual([0, 0]);
  });

  it('a frozen account', async () => {
    const w = await saleWorld({ frozen: true });
    expect(await w.review()).toMatchObject({ kind: 'not-offered', explanation: expect.stringContaining('froze') });
    expect(w.asked.build).toBe(0);
  });
});

describe('a wallet short of SOL', () => {
  const short = { balance: 2_000_000n };

  it('is told that closing its empty accounts would cover it, and offered that; nothing is closed', async () => {
    const w = await saleWorld({ ...short, empties: 3 });
    const result = await w.review();
    expect(result).toMatchObject({ kind: 'not-offered', closeFirst: { rentLamports: 6_117_840n } });
    if (result.kind === 'review') return;
    expect(result.closeFirst?.accounts).toHaveLength(3);
    expect(result.explanation).toBe(SALE_TEXT.needsSolOrClose('0.00093516', 3, '0.00611784'));
    expect([w.asked.build, w.wallet.calls.length, w.sent.length]).toEqual([0, 0, 0]);
    // Without empty accounts, with too few, or with too little to pay for a close: only "add SOL".
    for (const options of [short, { balance: 100_000n, empties: 1 }, { balance: 4_000n, empties: 3 }]) {
      const plain = await (await saleWorld(options)).review();
      expect(plain, JSON.stringify(options, (_, v: unknown) => (typeof v === 'bigint' ? String(v) : v))).toMatchObject({ kind: 'not-offered', explanation: expect.stringMatching(/^Add at least [\d.]+ SOL to this wallet first/) });
      expect(plain).not.toHaveProperty('closeFirst');
    }
  });
});

describe('the SOL a sale needs comes from the network\u2019s rent, never from a figure of ours', () => {
  // The Rent sysvar of 2026-12-11: 2,575 lamports per byte-year, a one-year threshold: 329,600 for a wallet, 754,475 for the temporary account.
  it('a wallet that is short at the test chain\u2019s rent is not at the mainnet\u2019s lower one', async () => {
    const old = await (await saleWorld({ balance: 2_000_000n })).review();
    expect(old).toMatchObject({ kind: 'not-offered' });
    expect(await (await saleWorld({ balance: 2_000_000n, rentPerByte: 2_575n })).review()).toMatchObject({ kind: 'review' });
  });

  it('and the shortfall it names is that rent plus the fee, to the lamport', async () => {
    const result = await (await saleWorld({ balance: 1_000_000n, rentPerByte: 2_575n })).review();
    // 329,600 (wallet) + 754,475 (temporary account) + 5,000 (the fee) - 1,000,000 = 89,075
    expect(result.kind === 'review' ? '' : result.explanation).toBe(SALE_TEXT.needsSol('0.000089075'));
  });
});

describe('the input mint is read again through the independent RPC (R6.1)', () => {
  it('a hook, a fee or another program that our own server did not mention blocks the sale before the wallet', async () => {
    const w = await saleWorld({ outOrder: 1_000_000n });
    w.knobs.nodeMint = { owner: TOKEN_2022, lamports: 1_461_600n, data: mintBytes({ decimals: 6, extensions: [EXT.transferHook(addressFrom(77))] }) };
    const result = await w.review();
    expect(result).toMatchObject({ kind: 'not-sold', explanation: SALE_BLOCKED_MESSAGE });
    expect(w.wallet.calls.length).toBe(0);
    expect(w.sent).toHaveLength(0);
    // The same sale with the independent RPC agreeing with our server is reviewed.
    expect((await (await saleWorld({ outOrder: 1_000_000n })).review()).kind).toBe('review');
  });
});

describe('selling', () => {
  it('signs the reviewed bytes, the relay accepts them, and the receipt is the chain\u2019s account of it', async () => {
    const w = await saleWorld({ wrapped: 7_000n });
    const review = reviewed(await w.review());
    expect(review.lines).toContain(SALE_TEXT.wrapped('0.000007'));
    const result = await w.controller.confirm(w.viewed, review);
    // The wallet also got back the 7,000 wrapped lamports and that account's rent: not what the sale paid.
    expect(result).toMatchObject({ kind: 'sold', receivedLamports: 1_000_000n, soldAmount: 5_000_000n, explanation: SALE_TEXT.sold('0.001') });
    if (result.kind !== 'sold') return;
    // The note is on the receipt itself, so it is still there when the receipt is read after a reload.
    expect(result.receipt?.transactions[0]?.received?.note).toBe(RECEIPT_TEXT.unwrapped('0.00204628'));
    expect(result.lines).toEqual([RECEIPT_TEXT.unwrapped('0.00204628'), SALE_TEXT.emptied('0.00203928')]);
    // The close is offered, not made: it is the close step's own transaction, for this account alone.
    expect(result.closeOffer).toEqual({ account: w.account, rentLamports: 2_039_280n });
    const body = w.sent[0]!.body;
    const asSent = routeArgumentsOf(decodeTransaction(fromBase64(String(body['prepared'])), undefined));
    expect(asSent?.inAmount).toBe(5_000_000n);
    // One transaction doing one thing: the sold account is not closed with it.
    expect(w.sent).toHaveLength(1);
    expect(await w.relayed(body)).toEqual({ result: { signature: w.sent[0]!.signature } });
    expect(body['sale']).toMatchObject({ inputAccount: w.account, requestedAmount: '5000000', minimumReceived: minimumReceivedFor(990_000n, 100n).toString() });
  });

  it('a part of the balance leaves the account, and says nothing of closing it', async () => {
    const w = await saleWorld();
    const result = await w.controller.confirm(w.viewed, reviewed(await w.review({ amount: 2_000_000n })));
    // No note either: the route's output and the wallet's change differ only by the fee.
    expect(result).toMatchObject({ kind: 'sold', soldAmount: 2_000_000n, lines: [], closeOffer: null });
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
    const w = await saleWorld({ tabLocks: locks });
    const review = reviewed(await w.review());
    held.add(`net-worthless.sale.${w.viewed.address}`); // the other tab is selling
    expect(await w.controller.confirm(w.viewed, review)).toMatchObject({ kind: 'not-signed', explanation: RUN_TEXT.saleElsewhere });
    expect([w.wallet.calls.length, w.sent.length]).toEqual([0, 0]);
  });

  it('declined in the wallet: nothing sent, and the review cannot be used again', async () => {
    const w = await saleWorld({ wallet: { sign: () => Promise.reject(Object.assign(new Error('User rejected the request.'), { code: 4001 })) } });
    const review = reviewed(await w.review());
    expect(await w.controller.confirm(w.viewed, review)).toMatchObject({ kind: 'not-signed' });
    expect(await w.controller.confirm(w.viewed, review)).toMatchObject({ explanation: SALE_TEXT.reviewAgain });
    expect([w.wallet.calls.length, w.sent.length]).toEqual([1, 0]);
  });
});

describe('one sale, once', () => {
  it('a lock left by a sale that has since expired is released before the token is called held', async () => {
    const w = await saleWorld();
    const lock = { signature: '1'.repeat(64), purpose: 'swap', accounts: [w.account], keys: [w.account, `mint:${MINT}`], lastValidBlockHeight: 1, expiredSeenAt: 0 };
    w.storage.setItem(RECORD_KEY, JSON.stringify({ version: 1, owners: { [w.viewed.address]: { planned: [], sent: [lock], pending: [lock] } } }));
    expect(said(await w.review())).toBe('review');
  });

  it('a sale that may still land holds the token, and says that and not "another tab"', async () => {
    const w = await saleWorld();
    const lock = { signature: '1'.repeat(64), purpose: 'swap', accounts: [w.account], keys: [w.account, `mint:${MINT}`], lastValidBlockHeight: 99_999_999, expiredSeenAt: null };
    w.storage.setItem(RECORD_KEY, JSON.stringify({ version: 1, owners: { [w.viewed.address]: { planned: [], sent: [lock], pending: [lock] } } }));
    expect(said(await w.review())).toBe(`not-sold: ${SALE_TEXT.heldEarlier}`);
    expect([w.asked.order, w.asked.build, w.wallet.calls.length]).toEqual([0, 0, 0]);
  });

  it('a review confirmed twice at once is signed once; the second is told to review again', async () => {
    const w = await saleWorld();
    const review = reviewed(await w.review());
    const [first, second] = await Promise.allSettled([w.controller.confirm(w.viewed, review), w.controller.confirm(w.viewed, review)]);
    expect(first).toMatchObject({ status: 'fulfilled', value: { kind: 'sold' } });
    expect(second).toMatchObject({ status: 'fulfilled', value: { kind: 'not-signed', explanation: SALE_TEXT.reviewAgain } });
    expect([w.wallet.calls.length, w.sent.length]).toEqual([1, 1]);
  });
});

