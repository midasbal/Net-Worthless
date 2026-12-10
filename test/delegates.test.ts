// R-N3, candidate 5a: an approval on a token account (an account's own delegate), read-only. A fact beside the holding, a line in the
// close review, and nothing that signs or sends. Kept apart from the issuer's permanent delegate on a Token-2022 mint.
import { describe, expect, it } from 'vitest';

import { createCloseController, type Review, type ReviewResult } from '@client/action-controller';
import { shortAddress } from '@core/address';
import { classify } from '@core/classify';
import { CLOSE_TEXT } from '@core/copy/actions';
import { evidenceFor } from '@core/evidence';
import type { MarketReading } from '@core/market';
import { parseDecimal } from '@core/money';

import { OWNER, world } from './support/execution-world';
import { addressFrom } from './support/token-bytes';

const DELEGATE = addressFrom(900);
const MINT = addressFrom(100);
const reading: MarketReading = { marketData: 'read', fetchedAt: 0, token: { name: 'N' as never, symbol: 'HBB' as never, imageUrl: null, decimals: 6, totalReserveUsd: null, volume24hUsd: null, topPools: [] }, price: { usd: parseDecimal('1'), status: 'current', lastTradeAt: 0 } };
const account = (over: object = {}) => ({ address: addressFrom(1), mint: MINT, owner: addressFrom(9), amount: 5_000_000n, decimals: 6, display: null, frozen: false, isNative: false, lamports: 2_039_280n, delegate: null, delegatedAmount: null, mintExtensions: [], accountExtensions: [], flags: [], condition: { kind: 'holding' }, ...over }) as never;
const risk = (...accounts: object[]) => {
  const holding = classify(accounts.map((a, i) => account({ address: addressFrom(i + 1), ...a })), new Map([[MINT, reading]]), new Map()).holdings[0];
  // An empty account is no holding at all: there is no row for a fact to be on.
  if (!holding) return [];
  return evidenceFor({ holding, solUsd: parseDecimal('60'), info: undefined, nowMs: 0 }).risk;
};
const approved = (...accounts: object[]) => risk(...accounts).filter((f) => f.id === 'account-delegate');

describe('the approval fact', () => {
  it('says who may move how much, as a fact, under the risk facts, with no link', () => {
    const [fact] = approved({ delegate: DELEGATE, delegatedAmount: 2_000_000n });
    expect(fact).toEqual({ id: 'account-delegate', source: 'chain', text: `${shortAddress(DELEGATE)} is approved to move up to 2 of this token from this account. It stays until it is revoked or the account is closed.` });
    expect(fact?.text).not.toMatch(/malicious|steal|drain|scam|danger|risk|rug/i);
  });

  it('is never more than the balance, and exact: the smaller of the two', () => {
    expect(approved({ delegate: DELEGATE, delegatedAmount: 18_446_744_073_709_551_615n })[0]?.text).toContain('up to 5 of');
    expect(approved({ delegate: DELEGATE, delegatedAmount: 1n })[0]?.text).toContain('up to 0.000001 of');
    expect(approved({ delegate: DELEGATE, delegatedAmount: 1_234_567n })[0]?.text).toContain('up to 1.234567 of');
  });

  it('one for each account that has one', () => {
    expect(approved({ delegate: DELEGATE, delegatedAmount: 1_000_000n }, { delegate: addressFrom(901), delegatedAmount: 2_000_000n }, {}).map((f) => f.text)).toEqual([
      `${shortAddress(DELEGATE)} is approved to move up to 1 of this token from this account. It stays until it is revoked or the account is closed.`,
      `${shortAddress(addressFrom(901))} is approved to move up to 2 of this token from this account. It stays until it is revoked or the account is closed.`,
    ]);
  });

  it.each([
    ['no delegate', {}],
    ['a delegate with an approval of nothing', { delegate: DELEGATE, delegatedAmount: 0n }],
    ['an approval without a delegate', { delegate: null, delegatedAmount: 5n }],
    ['an empty account: nothing could move (the recorded 4mAeCB case)', { delegate: DELEGATE, delegatedAmount: 1n, amount: 0n }],
    ['the owner itself as the delegate', { delegate: addressFrom(9), delegatedAmount: 1_000_000n }],
    ['a delegate that is markup', { delegate: '<img src=x onerror=alert(1)>', delegatedAmount: 1_000_000n }],
    ['a delegate that is a web address', { delegate: 'https://evil.example/claim', delegatedAmount: 1_000_000n }],
    ['a delegate that is not base58 of 32 bytes', { delegate: 'abc', delegatedAmount: 1_000_000n }],
    ['a delegate that is empty', { delegate: '', delegatedAmount: 1_000_000n }],
  ])('none for %s', (_name, over) => {
    expect(approved(over)).toEqual([]);
  });

  it('an empty account with an approval, beside an account with a balance and none, adds nothing to the holding', () => {
    expect(approved({}, { amount: 0n, delegate: DELEGATE, delegatedAmount: 1n })).toEqual([]);
  });

  it('kept apart from the issuer\u2019s permanent delegate: both can be on one holding, in their own words', () => {
    const facts = risk({ program: 'token-2022', delegate: DELEGATE, delegatedAmount: 1_000_000n, mintExtensions: [{ kind: 'permanentDelegate', delegate: addressFrom(902) }] });
    expect(facts.map((f) => f.id)).toEqual(['account-delegate', 'permanent-delegate']);
    expect(facts.map((f) => f.text)).toEqual([`${shortAddress(DELEGATE)} is approved to move up to 1 of this token from this account. It stays until it is revoked or the account is closed.`, "The issuer can move or burn anyone's tokens of this mint at any time"]);
    // The permanent delegate alone says nothing of any approval.
    expect(risk({ program: 'token-2022', mintExtensions: [{ kind: 'permanentDelegate', delegate: addressFrom(902) }] }).map((f) => f.id)).toEqual(['permanent-delegate']);
  });
});

describe('the close review', () => {
  const viewed = { address: OWNER, ownerKind: 'wallet' as const };
  const offered = (result: ReviewResult): Review => {
    if (result.kind !== 'offer') throw new Error(`no offer: ${result.explanation}`);
    return result.review;
  };
  const review = async (tokens: Parameters<typeof world>[0]) => {
    const w = await world(tokens);
    const review = offered(await createCloseController({ ...w.deps, executor: w.executor() }).prepare(viewed));
    return { w, review };
  };

  it('says that closing an empty account that has an approval ends it', async () => {
    const { review: one } = await review({ 0: {}, 1: { delegate: DELEGATE, delegatedAmount: 1n } });
    expect(one.lines).toContain(CLOSE_TEXT.approval(1));
    expect(CLOSE_TEXT.approval(1)).toBe('1 of these accounts has an approval for another address; closing it ends the approval.');
    const { review: two } = await review({ 0: { delegate: DELEGATE, delegatedAmount: 1n }, 1: { delegate: addressFrom(901), delegatedAmount: 7n }, 2: {} });
    expect(two.lines).toContain('2 of these accounts have an approval for another address; closing them ends the approvals.');
  });

  it('says nothing when none has one, and closes exactly what it did before', async () => {
    const { review: none } = await review({ 0: {}, 1: {} });
    expect(none.lines.join(' ')).not.toContain('approval');
    const { w, review: one } = await review({ 0: {}, 1: { delegate: DELEGATE, delegatedAmount: 1n } });
    expect([...one.accounts].length).toBe(2);
    expect(w.sent.length).toBe(0);
  });
});
