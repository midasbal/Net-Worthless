// R4.1: the close-empty controller over the real planner, gate, wallet session and executor. The chain is the model of
// test/support/chain-model.ts, the wallet signs with the RFC 8032 vectors, and "send" only records what it was given.
import { describe, expect, it } from 'vitest';

import { createCloseController, type ControllerState, type Review, type ReviewResult } from '@client/action-controller';
import type { Address, Mint } from '@core/address';
import { CLOSE_TEXT } from '@core/copy/actions';
import { RUN_TEXT, STOPPED_TEXT } from '@core/copy/run';
import { MAY_NOT_ACT, SIGN_REFUSED } from '@core/copy/wallet';
import { createGateApproved } from '@core/gate/factory';

import { consent, NO_TYPING } from './support/consent';
import type { BaseUnits } from '@core/money';
import { decodeTransaction, fromBase64 } from '@core/solana';

import { account, MINIMUM, PLAIN_MINT, RENT, type Token } from './support/chain-model';
import { OWNER, T0, world } from './support/execution-world';
import { signedByOne, type SignRequest } from './support/wallet-double';

const viewed = { address: OWNER, ownerKind: 'wallet' as const };
const empties = (n: number): Record<number, Token> => Object.fromEntries(Array.from({ length: n }, (_, i) => [i, {}]));
const names = (...n: number[]) => n.map((i) => account(i) as string).sort();
const no = () => Promise.reject(Object.assign(new Error('User rejected the request.'), { code: 4001 }));

async function setup(tokens: Record<number, Token>, options: Parameters<typeof world>[1] = {}) {
  const w = await world(tokens, options);
  const make = () => createCloseController({ ...w.deps, executor: w.executor() });
  return { ...w, controller: make(), make };
}

function offered(result: ReviewResult): Review {
  if (result.kind !== 'offer') throw new Error(`no offer: ${result.explanation}`);
  return result.review;
}

describe('what is reviewed', () => {
  it('offers the empty accounts only, with the SOL, the fees and the most they can be', async () => {
    const w = await setup({ 0: {}, 1: { amount: 5n }, 2: {}, 3: { refuses: 11 }, 4: { frozen: true } });
    const review = offered(await w.controller.prepare(viewed));
    // The holding is not part of this step; the one the simulation refuses is left out with its reason.
    expect([...review.accounts].sort()).toEqual(names(0, 2, 4));
    expect(review.leftOut.map((l) => l.account)).toEqual(names(3));
    expect([review.rentLamports, review.netLamports, review.maxFeeLamports]).toEqual([3n * RENT, 3n * RENT - review.feeLamports, 55_000n]);
    expect(review.button).toMatch(/^Take back about 0\.0061\d+ SOL: close 3 empty accounts\. Nothing is sold or burned\.$/);
    expect(review.lines.slice(0, 3)).toEqual([CLOSE_TEXT.returned('0.00611784'), expect.stringContaining('never more than 0.000055 SOL'), CLOSE_TEXT.requests(1, 1)]);
    expect([w.wallet.calls.length, w.sent.length]).toEqual([0, 0]);
  });

  it('closes only the account asked for, as its own transaction (the one a sale emptied)', async () => {
    const w = await setup({ 0: {}, 1: {}, 2: {} });
    const review = offered(await w.controller.prepare(viewed, { only: [account(1)] }));
    expect([review.accounts, review.transactions, review.leftOut]).toEqual([[account(1)], 1, []]);
    expect(await w.controller.confirm(review)).toMatchObject({ kind: 'done', receipt: { closedAccounts: 1, grossReturnedLamports: RENT } });
  });

  it('says there is nothing, or what is missing, and asks the wallet for neither', async () => {
    const none = await setup({ 0: { amount: 1n } });
    expect(await none.controller.prepare(viewed)).toMatchObject({ kind: 'nothing', explanation: RUN_TEXT.nothingToDo });
    const poor = await setup(empties(2), { balance: 1_000n });
    const result = await poor.controller.prepare(viewed);
    expect(result).toMatchObject({ kind: 'cannot', explanation: expect.stringMatching(/^Add at least [\d.]+ SOL to this wallet\./) });
    expect(none.wallet.calls.length + poor.wallet.calls.length).toBe(0);
  });

  it('offers nothing when the network keeps refusing', async () => {
    const w = await setup({ 0: { refuses: 11 } });
    expect(await w.controller.prepare(viewed)).toMatchObject({ kind: 'nothing', leftOut: [{ account: account(0) }] });
  });

  it('shows another wallet’s address read-only, and will not confirm it', async () => {
    const w = await setup(empties(1));
    const watching = createCloseController({ ...w.deps, session: { mayAct: () => ({ allowed: false, reason: 'another-address', explanation: MAY_NOT_ACT.anotherAddress }) }, executor: w.executor() });
    const review = offered(await watching.prepare(viewed));
    expect(review.permission.allowed).toBe(false);
    expect(await watching.confirm(review)).toMatchObject({ kind: 'nothing-sent', explanation: MAY_NOT_ACT.anotherAddress });
    expect(w.wallet.calls.length).toBe(0);
  });
});

describe('confirming', () => {
  it('closes what was listed and nothing that became empty afterwards, and reports it from the chain', async () => {
    const tokens: Record<number, Token> = { 0: {}, 1: {}, 2: { amount: 9n } };
    const w = await setup(tokens);
    const review = offered(await w.controller.prepare(viewed));
    // Account 2 is emptied elsewhere after the review (test-input).
    w.model.state.set(2, {});
    const result = await w.controller.confirm(review);
    expect(result).toMatchObject({ kind: 'done', receipt: { grossReturnedLamports: 2n * RENT, closedAccounts: 2, status: 'complete', figuresComplete: true } });
    expect(w.sent.flatMap((s) => decodeTransaction(fromBase64(s.transaction)).instructions.filter((i) => i.data[0] === 9).map((i) => i.accounts[0]?.address)).sort()).toEqual(names(0, 1));
  });

  it('tells the screen what each wallet request holds while it is open', async () => {
    const seen: string[] = [];
    let controller: { getState(): ControllerState } | null = null;
    const sign = (inputs: readonly SignRequest[]) => {
      const { stage, request } = controller!.getState();
      seen.push(`${stage} | ${request?.text}`);
      return signedByOne(inputs);
    };
    const w = await setup(empties(150), { wallet: { sign } });
    controller = w.controller;
    const review = offered(await w.controller.prepare(viewed));
    expect([review.transactions, review.walletRequests]).toEqual([9, 2]);
    expect(await w.controller.confirm(review)).toMatchObject({ kind: 'done' });
    expect(seen).toEqual([expect.stringMatching(/^awaiting-signature \| Wallet request 1 of 2: close 136 accounts, about [\d.]+ SOL back\.$/), expect.stringMatching(/^awaiting-signature \| Wallet request 2 of 2: close 14 accounts/)]);
    expect(w.controller.getState()).toMatchObject({ phase: 'finished', request: null });
  }, 30_000);

  it('with little SOL: one transaction first, counted as its own request', async () => {
    const seen: string[] = [];
    let controller: { getState(): ControllerState } | null = null;
    const sign = (inputs: readonly SignRequest[]) => {
      const { request } = controller!.getState();
      seen.push(`${request?.number}/${request?.of} ${request?.transactions}`);
      return signedByOne(inputs);
    };
    const w = await setup(empties(150), { wallet: { sign }, balance: MINIMUM + 5_000n });
    controller = w.controller;
    const review = offered(await w.controller.prepare(viewed));
    expect(review.walletRequests).toBe(2);
    expect(await w.controller.confirm(review)).toMatchObject({ kind: 'done' });
    expect(seen).toEqual(['1/2 1', '2/2 8']);
  }, 30_000);

  it('a refused wallet request sends nothing and says so; the list can be reviewed again', async () => {
    const w = await setup(empties(3), { wallet: { sign: no } });
    const review = offered(await w.controller.prepare(viewed));
    const result = await w.controller.confirm(review);
    expect(result).toMatchObject({ kind: 'nothing-sent', receipt: null });
    expect(result.explanation).toBe(`${SIGN_REFUSED.declined} ${RUN_TEXT.signAgain}`);
    expect([w.wallet.calls.length, w.sent.length, w.pending().length]).toEqual([1, 0, 0]);
    // The same review cannot be used again: it must be made afresh.
    expect(await w.controller.confirm(review)).toMatchObject({ kind: 'nothing-sent', explanation: CLOSE_TEXT.reviewAgain });
    expect(w.wallet.calls.length).toBe(1);
    expect(offered(await w.controller.prepare(viewed)).accounts).toHaveLength(3);
  });

  it('a refusal of the second request keeps what the first closed', async () => {
    const w = await setup(empties(150), { wallet: { sign: (inputs, call) => (call === 1 ? signedByOne(inputs) : no()) } });
    const result = await w.controller.confirm(offered(await w.controller.prepare(viewed)));
    expect(result).toMatchObject({ kind: 'partial', receipt: { grossReturnedLamports: 136n * RENT, closedAccounts: 136 } });
    expect(result.explanation).toContain('You declined in your wallet. Nothing more was sent.');
  }, 30_000);

  it('after a closed tab: settles what was sent, says how many remain, and offers only those', async () => {
    const w = await setup(empties(30));
    w.sleeps.crashAfter = 1;
    await expect(w.controller.confirm(offered(await w.controller.prepare(viewed)))).rejects.toThrow('the tab was closed');
    w.sleeps.crashAfter = Number.POSITIVE_INFINITY;
    const after = w.make();
    expect(await after.resume(OWNER)).toMatchObject({ closed: 17, remaining: 13 });
    expect(offered(await after.prepare(viewed)).accounts).toHaveLength(13);
  }, 30_000);

  it('a simulation that fails at the moment of signing: no request, nothing sent', async () => {
    const w = await setup(empties(1));
    const rpc = w.deps.rpc;
    let failing = false;
    // Once reviewed, every simulation fails in a way that names no account (test-input).
    Object.assign(w.deps, { rpc: async (body: Record<string, unknown>) => (failing && body['method'] === 'simulateTransaction' ? { value: { err: 'BlockhashNotFound', unitsConsumed: 0, accounts: null } } : rpc(body)) });
    const controller = w.make();
    const review = offered(await controller.prepare(viewed));
    failing = true;
    const result = await controller.confirm(review);
    expect([result.kind, result.explanation]).toEqual(['nothing-sent', `${CLOSE_TEXT.nothingSent} ${STOPPED_TEXT.unexpected} ${RUN_TEXT.signAgain}`]);
    expect([w.wallet.calls.length, w.sent.length]).toEqual([0, 0]);
  });
});

// ---- a burn approval that has lapsed (R4.2 builds the burn step on this) ------------------------------------------

const approval = (n: number, amount: bigint, expiresAt: number) => consent(createGateApproved({ ask: NO_TYPING, account: account(n) as Address, mint: PLAIN_MINT as Mint, rawAmount: amount as BaseUnits, decimals: 6, program: 'token', expiresAt }));

describe('a burn approval at build time', () => {
  const tokens = { 0: { amount: 5n } };

  it('already lapsed when planning: nothing is signed for it, and it is said', async () => {
    const w = await setup(tokens);
    const report = await w.executor().run(viewed, { burns: [approval(0, 5n, T0)] });
    expect([report.stage, report.explanation]).toEqual(['failed', `${RUN_TEXT.checkLapsed} ${RUN_TEXT.signAgain}`]);
    expect(report.leftOut).toEqual([{ account: account(0), reason: RUN_TEXT.checkLapsed }]);
    expect([w.wallet.calls.length, w.sent.length]).toEqual([0, 0]);
  });

  it('lapsing between planning and the wallet: the wallet is not asked', async () => {
    const w = await setup(tokens);
    const rpc = w.deps.rpc;
    // The blockhash arrives after the approval's minute is up (test-input: a slow network).
    Object.assign(w.deps, {
      rpc: async (body: Record<string, unknown>) => {
        if (body['method'] === 'getLatestBlockhash') await w.deps.sleep(61_000);
        return rpc(body);
      },
    });
    const report = await w.executor().run(viewed, { burns: [approval(0, 5n, T0 + 60_000)] });
    expect(report.transactions.map((t) => [t.outcome, t.explanation])).toEqual([['not-signed', RUN_TEXT.checkLapsed]]);
    expect([w.wallet.calls.length, w.sent.length]).toEqual([0, 0]);
  });

  it('closing never burns: a holding stays, whatever is listed', async () => {
    const w = await setup({ 0: { amount: 5n }, 1: {} });
    const result = await w.controller.confirm(offered(await w.controller.prepare(viewed)));
    expect(result.kind).toBe('done');
    expect(w.sent.flatMap((s) => decodeTransaction(fromBase64(s.transaction)).instructions.filter((i) => i.data[0] === 15))).toEqual([]);
  });
});
