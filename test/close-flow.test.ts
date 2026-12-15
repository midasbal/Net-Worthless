// The close flow as the page wires it (client/close-flow) over the model chain and the wallet double: one confirm, a decline
// that is final, what is told of each outcome, the receipt's headline, resuming after a reload, and the page guard.
import { describe, expect, it } from 'vitest';

import { ReadError } from '@client/account-reader';
import { createCloseFlow, noticesOf } from '@client/close-flow';
import type { ReviewResult } from '@client/action-controller';
import { RECEIPT_TEXT, RUN_TEXT } from '@core/copy/run';
import { SIGN_REFUSED } from '@core/copy/wallet';
import type { Fetch } from '@core/io';

import { OWNER, world } from './support/execution-world';

const viewed = { address: OWNER, ownerKind: 'wallet' as const };
const rejects = () => Promise.reject(Object.assign(new Error('User rejected the request.'), { code: 4001 }));
const landed = (n: number) => `${n} closed`;

/** Our two routes over the model chain, and the page's own flow above them. */
async function setup(options: Parameters<typeof world>[1] = {}) {
  const w = await world({ 0: {}, 1: {}, 2: {} }, options);
  const paths: string[] = [];
  /** What `/api/send` does; a test may change it. */
  const net = { send: w.deps.send };
  const fetch: Fetch = async (input, init) => {
    paths.push(String(input));
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    try {
      const result = await (String(input) === '/api/send' ? net.send(body) : w.deps.rpc(body));
      return new Response(JSON.stringify({ result }, (_, v) => (typeof v === 'bigint' ? v.toString() : (v as unknown))));
    } catch (error) {
      if (!(error instanceof ReadError)) throw error;
      return new Response(JSON.stringify({ error: { code: error.apiCode ?? 'upstream_error', message: '' } }), { status: 502 });
    }
  };
  const guarded: string[] = [];
  const page = { addEventListener: (type: string) => void guarded.push(`+${type}`), removeEventListener: (type: string) => void guarded.push(`-${type}`) };
  const make = () => createCloseFlow({ fetch, clock: w.deps.clock, sleep: w.deps.sleep, random: w.deps.random, pause: w.deps.pause, session: w.deps.session, store: { storage: w.storage, receipts: w.deps.receipts!, channel: null, tabLocks: null }, page });
  return { ...w, net, flow: make(), make, paths, guarded };
}

const offered = (result: ReviewResult) => {
  if (result.kind !== 'offer') throw new Error(result.explanation);
  return result.review;
};

describe('the page’s close flow', () => {
  it('sends through /api/send only, tells the landing once, and reads success from the receipt', async () => {
    const w = await setup();
    const review = offered(await w.flow.controller.prepare(viewed));
    expect([w.wallet.calls.length, w.paths.includes('/api/send')]).toEqual([0, false]);
    const result = await w.flow.controller.confirm(review);
    expect([w.wallet.calls.length, result.receipt?.status, result.receipt?.headline, result.receipt?.undone]).toEqual([1, 'complete', RECEIPT_TEXT.headline.complete, []]);
    expect([...new Set(w.paths)].sort()).toEqual(['/api/rpc', '/api/send']);
    expect(noticesOf(result, landed)).toEqual([{ tone: 'good', outcome: 'confirmed', text: '3 closed' }]);
    // The guard was up for the run, and is down again.
    expect(w.guarded).toEqual(['+beforeunload', '-beforeunload']);
    expect(result.receipt?.transactions[0]?.explorerUrl).toMatch(/^https:\/\//);
  });

  it('cannot be confirmed twice, with the same review or a copy of it', async () => {
    const w = await setup();
    const review = offered(await w.flow.controller.prepare(viewed));
    const first = w.flow.controller.confirm(review);
    await expect(async () => w.flow.controller.confirm(review)).rejects.toThrow();
    await first;
    expect((await w.flow.controller.confirm(review)).kind).toBe('nothing-sent');
    expect((await w.flow.controller.confirm({ ...review })).kind).toBe('nothing-sent');
    expect(w.wallet.calls.length).toBe(1);
  });

  it('takes a decline as final: the wallet is asked once and nothing is sent', async () => {
    const w = await setup({ wallet: { sign: rejects } });
    const result = await w.flow.controller.confirm(offered(await w.flow.controller.prepare(viewed)));
    expect([result.kind, w.wallet.calls.length, w.sent.length]).toEqual(['nothing-sent', 1, 0]);
    const [notice, ...others] = noticesOf(result, landed);
    expect([notice?.tone, notice?.text.startsWith(SIGN_REFUSED.declined), others]).toEqual(['care', true, []]);
    expect(w.flow.unresolved()).toBe(false);
  });

  it('keeps the guard up and refuses to forget while something may still land, then settles it after a reload', async () => {
    const w = await setup();
    const send = w.net.send;
    // The answer to the send is lost and then the network cannot be read: what happened is not known.
    w.net.send = async (body) => {
      await send(body);
      w.offline.reads = true;
      throw new ReadError('network');
    };
    const result = await w.flow.controller.confirm(offered(await w.flow.controller.prepare(viewed)));
    expect(result.run?.transactions.map((t) => t.outcome)).toEqual(['unresolved']);
    expect(noticesOf(result, landed).map((n) => [n.tone, n.outcome])).toEqual([['care', 'unresolved']]);
    expect([w.flow.unresolved(), w.guarded]).toEqual([true, ['+beforeunload']]);
    expect(await w.flow.forget(OWNER)).toBe(false);

    w.offline.reads = false;
    w.net.send = send;
    const reloaded = w.make();
    const report = await reloaded.controller.resume(OWNER);
    expect(report?.explanation).toBe(RUN_TEXT.alreadyClosed(3, 0));
    expect((await reloaded.executor.receipt(OWNER)).headline).toBe(RECEIPT_TEXT.headline.complete);
    expect(await reloaded.forget(OWNER)).toBe(true);
    expect(w.storage.data.size).toBe(0);
  });
});
