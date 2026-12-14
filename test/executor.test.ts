// R1.7: the execution state machine. The gate, the wallet session and the executor are the real ones; the chain is the model of
// test/support/chain-model.ts with a block height that moves with an injected clock, the wallet signs with the RFC 8032 vectors,
// and "send" only records what it was given. R1.8: its receipt, and the sale lock across two "tabs".
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { browserStore } from '@client/browser-store';
import { createExecutor, type Job, type RunStage, type TabLocks } from '@client/executor';
import { lastValidHeightOfSigned, observe, PENDING, type SignatureStatus } from '@core/confirmation';
import { EXECUTION, LIGHTHOUSE } from '@core/constants';
import { OUTCOME_TEXT, RECEIPT_TEXT } from '@core/copy/run';
import { createLedger, RECORD_KEY, type TabChannel } from '@core/run-record';
import { assembleV0, base58Of32Bytes, bytesOfAddress, closeAccount, decodeTransaction, fromBase64, setComputeUnitLimit, type InstructionSpec } from '@core/solana';

import { account, PLAIN_MINT, RENT, type Token } from './support/chain-model';
import { memory, OWNER, START_HEIGHT, world, type Answer, type Fate } from './support/execution-world';
import { signWith } from './support/signing';
import { addressFrom } from './support/token-bytes';
import { signedByOne } from './support/wallet-double';

const viewed = { address: OWNER, ownerKind: 'wallet' as const };
const SIGN_AGAIN = 'To continue, start again: your wallet will ask you to sign again.';
const empties = (n: number): Record<number, Token> => Object.fromEntries(Array.from({ length: n }, (_, i) => [i, {}]));
const outcomes = (r: { transactions: readonly { outcome: string }[] }) => r.transactions.map((t) => t.outcome);

/** A transaction over some accounts, for `submit`; with an amount it stands for a sale from the first of them. */
function job(accounts: readonly number[], saleMint?: string, rawAmount = 5n): Job {
  const instructions: InstructionSpec[] = [setComputeUnitLimit(20_000), ...accounts.map((n) => closeAccount({ account: account(n), destination: OWNER, owner: OWNER, program: 'token' }))];
  return {
    purpose: saleMint === undefined ? 'close' : 'swap',
    accounts: accounts.map(account),
    ...(saleMint === undefined ? {} : { sale: { mint: saleMint, account: account(accounts[0] ?? 0), rawAmount } }),
    prepare: (recent) => ({ ...recent, bytes: assembleV0({ feePayer: OWNER, blockhash: recent.blockhash, lastValidBlockHeight: BigInt(recent.lastValidBlockHeight), instructions }).bytes }),
    terms: {},
  };
}

/** Every send was made while its blockhash was good. */
const sentInTime = (w: Awaited<ReturnType<typeof world>>) => w.sent.every((s) => s.height <= (w.chainOf.get(s.signature)?.lastValid ?? Number.POSITIVE_INFINITY));

describe('what became of a signature', () => {
  const seen = (status: SignatureStatus | null, blockHeight = 100, nowMs = 0) => ({ status, blockHeight, lastValidBlockHeight: 100, nowMs });
  const confirmed: SignatureStatus = { err: null, confirmationStatus: 'confirmed', confirmations: 3 };

  it('is confirmed or failed by its status, and stays pending while only processed', () => {
    expect(observe(PENDING, seen(confirmed))).toEqual({ kind: 'confirmed' });
    expect(observe(PENDING, seen({ err: null, confirmationStatus: null, confirmations: null }))).toEqual({ kind: 'confirmed' });
    expect(observe(PENDING, seen({ err: 'X', confirmationStatus: 'finalized', confirmations: null }))).toEqual({ kind: 'failed', error: 'X' });
    expect(observe(PENDING, seen({ err: null, confirmationStatus: 'processed', confirmations: 0 }))).toBe(PENDING);
    expect(observe(PENDING, seen(null))).toBe(PENDING); // at its last valid height it can still land
  });

  it('past expiry it may have landed: only a second look, some seconds later, calls it expired', () => {
    const maybe = observe(PENDING, seen(null, 101, 1_000));
    expect(maybe).toEqual({ kind: 'pending', expiredSeenAt: 1_000 });
    expect(observe(maybe, seen(null, 102, 1_000 + EXECUTION.recheckMs - 1))).toBe(maybe);
    expect(observe(maybe, seen(null, 130, 1_000 + EXECUTION.recheckMs))).toEqual({ kind: 'expired' });
    expect(observe(maybe, seen(confirmed, 130, 9_999_999))).toEqual({ kind: 'confirmed' });
  });

  it('expires by the blockhash that was signed', () => {
    const base = { preparedBlockhash: 'a', preparedLastValidBlockHeight: 500, heightAfterSigning: 400 };
    expect(lastValidHeightOfSigned({ ...base, signedBlockhash: 'a' })).toBe(500);
    expect(lastValidHeightOfSigned({ ...base, signedBlockhash: 'b' })).toBe(400 + 150 + 30);
  });
});

describe('a run', () => {
  it('goes wave by wave from fresh reads, one send a second, and leaves no record', { timeout: 30_000 }, async () => {
    const w = await world(empties(150));
    const executor = w.executor();
    const stages: RunStage[] = [];
    executor.subscribe((s) => stages.at(-1) !== s.stage && stages.push(s.stage));
    const report = await executor.run(viewed);
    expect(report).toMatchObject({ stage: 'done', explanation: 'Done.' });
    expect(w.model.state.size).toBe(0);
    expect(w.wallet.calls.map((c) => c.length)).toEqual([8, 1]); // two waves, two prompts
    expect(stages).toEqual(['planning', 'simulating', 'awaiting-signature', 'sending', 'confirming', 'planning', 'simulating', 'awaiting-signature', 'sending', 'confirming', 'planning', 'done']);
    const gaps = w.sent.slice(1).map((s, i) => s.at - (w.sent[i]?.at ?? 0));
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(EXECUTION.sendSpacingMs);
    expect(w.storage.data.size).toBe(0);
  });

  it('works with a wallet that signs one at a time', async () => {
    const w = await world(empties(30), { wallet: { sign: (inputs) => signedByOne(inputs.slice(0, 1)) } });
    expect(outcomes(await w.executor().run(viewed))).toEqual(['confirmed', 'confirmed']);
    expect(w.wallet.calls.map((c) => c.length)).toEqual([2, 1]);
  });

  it('stops where the user declines, saying what was done and what was not', { timeout: 30_000 }, async () => {
    const w = await world(empties(150), { wallet: { sign: (inputs, call) => (call === 1 ? signedByOne(inputs) : Promise.reject(Object.assign(new Error('no'), { code: 4001 }))) } });
    const report = await w.executor().run(viewed);
    expect(report.stage).toBe('partial');
    expect(report.explanation.endsWith(SIGN_AGAIN)).toBe(true);
    expect(outcomes(report)).toEqual([...Array<string>(8).fill('confirmed'), 'not-signed']);
    // Eight transactions of this run did go out: the refusal of the second request must not say nothing was sent.
    expect(report.explanation).toBe(`You declined in your wallet. Nothing more was sent. ${SIGN_AGAIN}`);
    expect(w.wallet.calls).toHaveLength(2);
    expect(w.storage.data.size).toBe(0);
  });

  it('one lands and the next expires: re-sent only while valid, then explained, with no second prompt', async () => {
    const w = await world(empties(30), { fates: ['lands', 'lost'] });
    const report = await w.executor().run(viewed);
    expect(report.stage).toBe('partial');
    expect(outcomes(report)).toEqual(['confirmed', 'expired']);
    const lost = w.sent.filter((s) => s.signature === report.transactions[1]?.signature);
    expect(lost.length).toBeGreaterThan(3);
    expect(new Set(lost.map((s) => s.transaction)).size).toBe(1); // the same signed bytes
    expect(Math.min(...lost.slice(1).map((s, i) => s.at - (lost[i]?.at ?? 0)))).toBeGreaterThanOrEqual(EXECUTION.resendMs);
    expect(sentInTime(w)).toBe(true);
    expect(w.height()).toBeGreaterThan((w.chainOf.get(lost[0]?.signature ?? '')?.lastValid ?? 0) + 5); // it was watched past expiry
    expect(report.explanation).toBe(`Part of it did not go through. ${SIGN_AGAIN}`);
    expect(w.wallet.calls).toHaveLength(1);
    expect(w.pending()).toEqual([]);
  });

  it('a status that shows only after expiry still counts: may have landed, and had', async () => {
    const w = await world(empties(3), { fates: ['late'] });
    const report = await w.executor().run(viewed);
    expect([report.stage, outcomes(report)]).toEqual(['done', ['confirmed']]);
    expect(sentInTime(w)).toBe(true);
  });

  it('a transaction that ran and failed is reported with what it means', async () => {
    const w = await world(empties(3), { fates: ['fails'] });
    const report = await w.executor().run(viewed);
    expect([report.stage, outcomes(report)]).toEqual(['failed', ['failed']]);
    expect(report.transactions[0]?.explanation).toBe('The network ran it and it failed. It holds tokens again, so it cannot be closed. Nothing in it happened, and its fee was charged.');
  });

  it('names the wallet’s own check when that is what failed, though it sits before our instructions', async () => {
    const guard: InstructionSpec = { programId: LIGHTHOUSE.programId, accounts: [{ address: OWNER, role: 'readonly' }], data: Uint8Array.from(Buffer.from('06040203000001000000000000000000', 'hex')) };
    const w = await world(empties(3), {
      wallet: {
        sign: async (inputs) =>
          inputs.map((i) => {
            const tx = decodeTransaction(i.transaction);
            const ours = tx.instructions.map((x) => ({ programId: x.programId, accounts: x.accounts.map((a) => ({ address: a.address, role: a.signer ? ('writable-signer' as const) : a.writable ? ('writable' as const) : ('readonly' as const) })), data: x.data }));
            return { signedTransaction: signWith('one', assembleV0({ feePayer: OWNER, blockhash: '2'.repeat(32), lastValidBlockHeight: 1n, instructions: [guard, ...ours] }).bytes) };
          }),
      },
    });
    const rpc = w.deps.rpc;
    const report = await createExecutor({ ...w.deps, rpc: async (body) => (body['method'] === 'getSignatureStatuses' ? { value: (body['signatures'] as string[]).map(() => ({ err: { InstructionError: [0, { Custom: 6400 }] }, confirmationStatus: 'confirmed', confirmations: 1 })) } : rpc(body)) }).run(viewed);
    expect(report.transactions[0]?.explanation).toContain('A safety check your wallet added stopped it.');
  });

  it('a replaced blockhash is accepted, and watched for its own life', async () => {
    const replaced = async (inputs: readonly { transaction: Uint8Array }[]) =>
      inputs.map((i) => {
        const bytes = Uint8Array.from(i.transaction);
        const ours = bytesOfAddress(decodeTransaction(i.transaction).blockhash);
        const at = Buffer.from(bytes).indexOf(Buffer.from(ours), 65);
        bytes.fill(1, at, at + 32);
        return { signedTransaction: signWith('one', bytes) };
      });
    const w = await world(empties(3), { fates: ['lost'], wallet: { sign: replaced } });
    const records: number[] = [];
    const set = w.storage.setItem;
    w.storage.setItem = (k, v) => {
      records.push(...(JSON.parse(v).owners[OWNER]?.pending ?? []).map((p: { lastValidBlockHeight: number }) => p.lastValidBlockHeight));
      set(k, v);
    };
    const report = await w.executor().run(viewed);
    expect(decodeTransaction(fromBase64(w.sent[0]?.transaction ?? '')).blockhash).toBe(base58Of32Bytes(new Uint8Array(32).fill(1)));
    expect(outcomes(report)).toEqual(['expired']);
    expect(records[0]).toBe(w.sent[0]!.height + 150 + 30); // the height read after the wallet returned, not the prepared one
    expect(w.height()).toBeGreaterThan(records[0] ?? Number.POSITIVE_INFINITY);
  });
});

describe('what a send answers', () => {
  const runWith = async (answers: readonly Answer[], fates: readonly Fate[] = []) => {
    const w = await world(empties(3), { answers, fates });
    return { w, report: await w.executor().run(viewed) };
  };

  it('a refusal by the relay or twice by the preflight ends it unsent, with no loop', async () => {
    const policy = await runWith(['policy']);
    expect([outcomes(policy.report), policy.w.sent.length]).toEqual([['refused'], 1]);
    const preflight = await runWith(['refuse', 'refuse']);
    expect([outcomes(preflight.report), preflight.w.sent.length]).toEqual([['refused'], 2]);
    expect((preflight.w.sent[1]?.at ?? 0) - (preflight.w.sent[0]?.at ?? 0)).toBeGreaterThanOrEqual(EXECUTION.preflightRetryMs);
  });

  it('a 429 is waited out as asked; a send with no answer is watched, not given up', async () => {
    const busy = await runWith(['busy']);
    expect(outcomes(busy.report)).toEqual(['confirmed']);
    expect((busy.w.sent[1]?.at ?? 0) - (busy.w.sent[0]?.at ?? 0)).toBeGreaterThanOrEqual(5_000);
    const two = await world(empties(30), { answers: ['busy'] });
    expect(outcomes(await two.executor().run(viewed))).toEqual(['confirmed', 'confirmed']);
    expect((two.sent[1]?.at ?? 0) - (two.sent[0]?.at ?? 0)).toBeGreaterThanOrEqual(5_000); // the others wait too: the limit is on us
    const dropped = await runWith(['drop']);
    expect([outcomes(dropped.report), dropped.w.sent.length]).toEqual([['confirmed'], 1]);
  });

  it('after five 429s it stops sending and only watches', async () => {
    const { w, report } = await runWith(Array<Answer>(9).fill('busy'));
    expect([outcomes(report), w.sent.length]).toEqual([['expired'], 5]);
  });
});

describe('an interrupted run', () => {
  it('with the network gone: nothing is re-sent blind, it ends unresolved, and nothing is offered over those accounts', async () => {
    const w = await world(empties(3), { fates: ['lost'] });
    const executor = w.executor();
    executor.subscribe((s) => {
      if (s.stage === 'confirming') w.offline.reads = true;
    });
    const report = await executor.run(viewed);
    expect([report.stage, outcomes(report)]).toEqual(['failed', ['unresolved']]);
    // It may still have landed: the run does not then invite another signature.
    expect(report.explanation).toBe(OUTCOME_TEXT.unresolved);
    expect(w.sent.length).toBeLessThanOrEqual(2);
    expect(w.pending()).toHaveLength(1);

    // Back, before expiry: the accounts are held, and the wallet is not asked again.
    w.offline.reads = false;
    const early = await createExecutor({ ...w.deps, rpc: async (b) => (b['method'] === 'getBlockHeight' ? START_HEIGHT + 20 : w.deps.rpc(b)) }).run(viewed);
    expect(early.explanation).toContain('may still land');
    expect(w.wallet.calls).toHaveLength(1);
  });

  it('after a closed tab: resume only looks, counts what is closed, and clears the record', async () => {
    const w = await world(empties(30), { fates: ['lands', 'lands'] });
    w.sleeps.crashAfter = 2;
    await expect(w.executor().run(viewed)).rejects.toThrow('the tab was closed');
    expect(w.pending()).toHaveLength(2);
    w.sleeps.crashAfter = Number.POSITIVE_INFINITY;
    const before = w.sent.length;
    const resumed = await w.executor().resume(OWNER);
    expect(resumed).toMatchObject({ closed: 30, remaining: 0, explanation: "You've already closed 30 accounts; 0 remain." });
    expect([w.sent.length, w.wallet.calls.length, w.storage.data.size]).toEqual([before, 1, 0]);
    expect(await w.executor().resume(OWNER)).toBeNull();
  });

  it('with the record lost: the chain alone keeps what landed from being sent again', async () => {
    const w = await world(empties(3));
    w.sleeps.crashAfter = 1;
    await expect(w.executor().run(viewed)).rejects.toThrow();
    const executor = w.executor();
    executor.clearLocalData();
    w.sleeps.crashAfter = Number.POSITIVE_INFINITY;
    expect(await executor.run(viewed)).toMatchObject({ stage: 'done', explanation: 'There is nothing to take back here.' });
    expect([w.sent.length, w.wallet.calls.length]).toEqual([1, 1]);
  });

  it('an edited record is ignored', async () => {
    const w = await world(empties(1));
    w.storage.data.set(RECORD_KEY, '{"version":1,"owners":{"x":{"planned":"all"}}}');
    expect(w.pending()).toEqual([]);
    expect(await w.executor().resume(OWNER)).toBeNull();
  });
});

describe('never a second sale of a token while one may land', () => {
  const MINT = PLAIN_MINT;
  const holdings = (n: number): Record<number, Token> => Object.fromEntries(Array.from({ length: n }, (_, i) => [i, { amount: 9n }]));

  it('even when the first was refused: held until the chain says so or it expires', async () => {
    const w = await world(holdings(3), { answers: ['refuse', 'refuse'] });
    const executor = w.executor();
    expect((await executor.submit(viewed, [job([0], MINT)])).map((t) => t.outcome)).toEqual(['refused']);
    expect(executor.maySell(OWNER, MINT)).toBe(false);
    expect((await executor.submit(viewed, [job([1], MINT)])).map((t) => t.outcome)).toEqual(['held']);
    expect(w.wallet.calls).toHaveLength(1);

    w.pass(200);
    expect((await executor.submit(viewed, [job([1], MINT)])).map((t) => t.outcome)).toEqual(['held']); // may have landed: looked at once
    w.pass(20);
    expect((await executor.submit(viewed, [job([1], MINT)])).map((t) => t.outcome)).toEqual(['confirmed']);
    expect(executor.maySell(OWNER, MINT)).toBe(true);
  });

  it('is not sent if the record cannot be written, and stays held in memory', async () => {
    const w = await world({ ...holdings(1), 1: {} });
    w.storage.broken = true;
    const executor = w.executor();
    expect((await executor.submit(viewed, [job([0], MINT)])).map((t) => t.outcome)).toEqual(['refused']);
    expect([w.sent.length, executor.maySell(OWNER, MINT)]).toEqual([0, false]);
    expect((await executor.submit(viewed, [job([1])])).map((t) => t.outcome)).toEqual(['confirmed']); // a close cannot happen twice
  });

  it('is not offered for more than the account holds now, nor for another mint', async () => {
    const w = await world(holdings(1));
    const executor = w.executor();
    for (const sale of [job([0], MINT, 10n), job([0], addressFrom(77), 1n), job([5], MINT, 1n)]) {
      const [report] = await executor.submit(viewed, [sale]);
      expect(report).toMatchObject({ outcome: 'not-signed', explanation: expect.stringContaining('holds less of this token') });
    }
    expect(w.wallet.calls).toHaveLength(0);
    expect((await executor.submit(viewed, [job([0], MINT, 9n)])).map((t) => t.outcome)).toEqual(['confirmed']);
  });

  it('is not sent if another tab signed one while the wallet was open', async () => {
    const w = await world(holdings(2), {
      wallet: {
        sign: (inputs) => {
          const other = { signature: 'x', purpose: 'swap', accounts: [account(1)], keys: [account(1), `mint:${MINT}`], lastValidBlockHeight: 5_000, expiredSeenAt: null };
          w.storage.data.set(RECORD_KEY, JSON.stringify({ version: 1, owners: { [OWNER]: { planned: [], sent: [other], pending: [other] } } }));
          return signedByOne(inputs);
        },
      },
    });
    expect((await w.executor().submit(viewed, [job([0], MINT)])).map((t) => t.outcome)).toEqual(['held']);
    expect(w.sent).toEqual([]);
  });
});

describe('two tabs of one browser', () => {
  const MINT = PLAIN_MINT;
  /** BroadcastChannel as the tabs see it (delivered at once), and Web Locks. */
  function browser() {
    const listeners = new Map<number, (m: unknown) => void>();
    const held = new Set<string>();
    let tabs = 0;
    const channel = (): TabChannel => {
      const me = (tabs += 1);
      return { post: (m) => listeners.forEach((hear, id) => id !== me && hear(structuredClone(m))), listen: (hear) => void listeners.set(me, hear) };
    };
    const tabLocks: TabLocks = {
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
    return { channel, tabLocks };
  }

  it('the second cannot open the wallet for a sale while the first has it open', async () => {
    let release = () => {};
    const open = new Promise<void>((done) => (release = done));
    const w = await world({ 0: { amount: 9n }, 1: { amount: 9n } }, { wallet: { sign: async (inputs) => (await open, signedByOne(inputs)) } });
    const b = browser();
    const [one, two] = [1, 2].map(() => createExecutor({ ...w.deps, channel: b.channel(), tabLocks: b.tabLocks })) as [ReturnType<typeof createExecutor>, ReturnType<typeof createExecutor>];
    const first = one.submit(viewed, [job([0], MINT)]);
    const [second] = await two.submit(viewed, [job([1], MINT)]);
    expect(second).toMatchObject({ outcome: 'held', explanation: 'A sale is already in progress in another tab of this browser.' });
    release();
    expect((await first).map((t) => t.outcome)).toEqual(['confirmed']);
    expect(w.wallet.calls).toHaveLength(1);
  });

  it('a lock is seen at once by the other tab, and by one opened later, even with no storage', async () => {
    const w = await world({ 0: { amount: 9n } }, { answers: ['refuse', 'refuse'] });
    const b = browser();
    const none = memory();
    none.broken = true;
    const one = createExecutor({ ...w.deps, channel: b.channel(), tabLocks: b.tabLocks });
    const two = createExecutor({ ...w.deps, storage: none, channel: b.channel() });
    let told = 0;
    two.subscribe(() => (told += 1));
    await one.submit(viewed, [job([0], MINT)]); // refused: still held until it expires
    expect([two.maySell(OWNER, MINT), told > 0]).toEqual([false, true]);
    const later = createExecutor({ ...w.deps, storage: memory(), channel: b.channel() });
    expect(later.maySell(OWNER, MINT)).toBe(false);

    w.pass(200);
    await one.submit(viewed, [job([0], MINT)]);
    w.pass(20);
    expect((await one.submit(viewed, [job([0], MINT)])).map((t) => t.outcome)).toEqual(['confirmed']);
    expect([two.maySell(OWNER, MINT), later.maySell(OWNER, MINT)]).toEqual([true, true]); // the release travels too
  });

  it('the browser adapter lives with storage that refuses, and with no channel or locks', async () => {
    const blocked = browserStore({
      get localStorage(): Storage {
        throw new Error('SecurityError');
      },
    });
    expect([blocked.channel, blocked.tabLocks]).toEqual([null, null]);
    expect(() => blocked.storage.getItem('k')).toThrow();
    const w = await world({ 0: { amount: 9n }, 1: {} });
    const executor = createExecutor({ ...w.deps, ...blocked });
    expect(await executor.resume(OWNER)).toBeNull();
    expect((await executor.submit(viewed, [job([0], MINT)])).map((t) => t.outcome)).toEqual(['refused']); // no record, no sale
    expect((await executor.submit(viewed, [job([1])])).map((t) => t.outcome)).toEqual(['confirmed']);
    executor.clearLocalData();
  });

  it('the browser adapter carries messages over a real BroadcastChannel', async () => {
    const made: BroadcastChannel[] = [];
    class Tracked extends BroadcastChannel {
      constructor(name: string) {
        super(name);
        made.push(this);
      }
    }
    const [one, two] = [browserStore({ BroadcastChannel: Tracked }), browserStore({ BroadcastChannel: Tracked })];
    const heard = new Promise<unknown>((done) => two.channel?.listen(done));
    one.channel?.post({ kind: 'ask' });
    expect(await heard).toEqual({ kind: 'ask' });
    made.forEach((c) => c.close());
  });
});

describe('the receipt of a session', () => {
  it('gross is the rent of the closed accounts; net is it less the fees, as the wallet’s balance shows', async () => {
    const w = await world(empties(30));
    const executor = w.executor();
    await executor.run(viewed);
    const r = await executor.receipt(OWNER);
    expect([r.figuresComplete, r.transactions.length, r.closedAccounts, r.undone]).toEqual([true, 2, 30, []]);
    expect(r.grossReturnedLamports).toBe(30n * RENT);
    expect(r.netChangeLamports).toBe(30n * RENT - r.feeLamports);
    expect(r.balanceLamports).toBe(1_000_000_000n + r.netChangeLamports);
  });

  it('of a partly confirmed run lists what is left and why', async () => {
    const w = await world(empties(30), { fates: ['lands', 'lost'] });
    const executor = w.executor();
    await executor.run(viewed);
    const r = await executor.receipt(OWNER);
    const first = r.transactions[0]?.accounts.length ?? 0;
    expect([r.figuresComplete, r.closedAccounts, r.undone?.length]).toEqual([true, first, 30 - first]);
    expect(r.undone?.[0]?.reason).toContain('did not land');
  });

  it('the run record keeps every wave’s signatures, released or not', () => {
    const ledger = createLedger(memory(), null);
    const signed = (signature: string) => ({ signature, purpose: 'close' as const, accounts: [signature], keys: [signature], lastValidBlockHeight: 1, expiredSeenAt: null });
    ledger.hold(OWNER, [signed('a')], ['a', 'b']);
    ledger.update(OWNER, 'a', null);
    ledger.hold(OWNER, [signed('b')], ['a', 'b']);
    expect([ledger.read(OWNER).sent.map((p) => p.signature), ledger.locks(OWNER).map((p) => p.signature)]).toEqual([['a', 'b'], ['b']]);
  });

  it('after a reload, has what had confirmed before it and what confirmed only after', async () => {
    const w = await world(empties(30), { fates: ['lands', 'late'] });
    w.sleeps.crashAfter = 3; // the third send is the second transaction going out again
    await expect(w.executor().run(viewed)).rejects.toThrow('the tab was closed');
    expect(w.pending()).toHaveLength(1); // the first had confirmed and been released
    w.sleeps.crashAfter = Number.POSITIVE_INFINITY;
    const executor = w.executor();
    await executor.resume(OWNER);
    const r = await executor.receipt(OWNER);
    expect(r.transactions.map((t) => [t.outcome, t.verified])).toEqual([['confirmed', true], ['confirmed', true]]);
    expect([r.figuresComplete, r.closedAccounts, r.grossReturnedLamports, r.undone]).toEqual([true, 30, 30n * RENT, []]);
    expect(w.storage.data.size).toBe(0);
  });
});

describe('R5.1: after a reload the receipt is read from the chain again', () => {
  it('an unknown confirmation is shown as unknown, and resolved by the next reading', async () => {
    const w = await world(empties(3));
    // Sent, and then the network cannot be asked: the run gives up with it unresolved (test-input).
    const send = w.deps.send;
    Object.assign(w.deps, { send: async (body: Record<string, unknown>) => { const answer = await send(body); w.offline.reads = true; return answer; } });
    const first = w.executor();
    await first.run(viewed);
    const unknown = await first.receipt(OWNER);
    expect([unknown.status, unknown.transactions[0]?.standing, unknown.closedAccounts, unknown.headline]).toEqual(['unknown', 'unknown', 0, RECEIPT_TEXT.headline.unknown]);

    // The tab is reloaded and the network is back: nothing is taken from storage but the transaction's name.
    w.offline.reads = false;
    const after = await w.executor().receipt(OWNER);
    expect(after.transactions.map((t) => [t.standing, t.verified])).toEqual([['landed', true]]);
    expect([after.status, after.closedAccounts, after.grossReturnedLamports, after.undone]).toEqual(['complete', 3, 3n * RENT, []]);
  });

  it('one that never landed is unknown until well past its expiry, then did not land', async () => {
    const w = await world(empties(1), { fates: ['lost'] });
    // A tab closed before it knew: only the signature and its last valid height are kept.
    w.sleeps.crashAfter = 1;
    await expect(w.executor().run(viewed)).rejects.toThrow('the tab was closed');
    w.sleeps.crashAfter = Number.POSITIVE_INFINITY;
    expect((await w.executor().receipt(OWNER)).transactions.map((t) => t.standing)).toEqual(['unknown']);
    w.pass(150 + 150 + 5); // past its blockhash, and then the margin
    const late = await w.executor().receipt(OWNER);
    expect([late.transactions.map((t) => t.standing), late.status, late.undone?.[0]?.reason]).toEqual([['did-not-land'], 'nothing', OUTCOME_TEXT.expired]);
  });

  it('a partial run reads the same after a reload: what landed, what failed, and what was never asked for', async () => {
    // 150 accounts are two wallet requests; the second of the first request\u2019s transactions fails, so the second request is never made.
    const w = await world(empties(150), { fates: ['lands', 'fails'] });
    const executor = w.executor();
    await executor.run(viewed);
    const before = await executor.receipt(OWNER);
    const after = await w.executor().receipt(OWNER);
    const shape = (r: typeof before) => [r.status, r.transactions.filter((t) => t.standing === 'landed').length, r.transactions.filter((t) => t.standing === 'failed').length, r.closedAccounts, r.undone?.length];
    expect(shape(before)).toEqual(['partial', 7, 1, 119, 31]);
    expect(shape(after)).toEqual(shape(before));
    expect(w.wallet.calls.length).toBe(1);
    // The run\u2019s own reasons are gone with the page; what is left is still listed.
    expect(after.undone?.filter((u) => u.reason === RECEIPT_TEXT.stillThere).length).toBe(14);
  }, 30_000);

  it('"Clear local data" removes the list', async () => {
    const w = await world(empties(1));
    const executor = w.executor();
    await executor.run(viewed);
    executor.clearLocalData();
    expect((await w.executor().receipt(OWNER)).transactions).toEqual([]);
    expect([w.deps.receipts!.getItem('net-worthless.receipt.v1'), w.storage.data.size]).toEqual([null, 0]);
  });
});

describe('the three rules, over any mix of answers', () => {
  const step = fc.record({ accounts: fc.uniqueArray(fc.integer({ min: 0, max: 3 }), { minLength: 1, maxLength: 2 }), sale: fc.boolean(), offline: fc.boolean(), wait: fc.integer({ min: 0, max: 250 }) });
  const model = fc.record({
    steps: fc.array(step, { minLength: 2, maxLength: 4 }),
    fates: fc.array(fc.constantFrom<Fate>('lands', 'fails', 'lost', 'late'), { maxLength: 6 }),
    answers: fc.array(fc.constantFrom<Answer>('ok', 'drop', 'refuse', 'busy', 'policy'), { maxLength: 8 }),
  });

  it('one unresolved transaction per account, sent only while valid, nothing signed over an unresolved one', { timeout: 30_000 }, async () => {
    await fc.assert(
      fc.asyncProperty(model, async ({ steps, fates, answers }) => {
        const w = await world(Object.fromEntries([0, 1, 2, 3].map((n) => [n, { amount: 9n }])), { fates, answers });
        const signed: { signature: string; accounts: readonly string[]; sale: boolean; lastValid: number }[] = [];
        for (const s of steps) {
          const mint = s.sale ? PLAIN_MINT : undefined;
          const executor = w.executor(); // a reload before every step: only the record carries over
          if (s.offline) executor.subscribe((state) => void (state.stage === 'confirming' && (w.offline.reads = true)));
          const at = w.height();
          const [report] = await executor.submit(viewed, [job(s.accounts, mint)]);
          w.offline.reads = false;
          if (report && report.outcome !== 'held' && report.outcome !== 'not-signed') {
            for (const earlier of signed) {
              if (!earlier.accounts.some((a) => report.accounts.includes(a))) continue;
              const onChain = w.chainOf.get(earlier.signature)?.status(at) != null;
              // A close the relay or the preflight turned away never left, and cannot happen twice anyway.
              const neverLeft = !earlier.sale && !w.chainOf.has(earlier.signature);
              expect(onChain || neverLeft || w.height() > earlier.lastValid, 'signed over an unresolved transaction').toBe(true);
            }
            const first = w.sent.find((x) => x.signature === report.signature);
            if (report.signature) signed.push({ signature: report.signature, accounts: report.accounts, sale: s.sale, lastValid: (first?.height ?? w.height()) + 150 });
          }
          w.pass(s.wait);
        }
        expect(sentInTime(w)).toBe(true);
      }),
    );
  });
});

// ---- after a reload during a sale: a sentence about the sale, never the closing of accounts --------------------------------

describe('resume after a reload says what happened to what was signed', () => {
  const swap = (signature: string) => ({ signature, purpose: 'swap', accounts: [account(0)], keys: [account(0)], lastValidBlockHeight: 1, expiredSeenAt: 0 });
  const leave = async (signatures: readonly string[], landed: Readonly<Record<string, 'ok' | 'failed'>> = {}, planned: readonly string[] = []) => {
    const w = await world({ 0: { amount: 9n } });
    const pending = signatures.map(swap);
    w.storage.setItem(RECORD_KEY, JSON.stringify({ version: 1, owners: { [OWNER]: { planned, sent: pending, pending } } }));
    for (const [signature, how] of Object.entries(landed)) w.chainOf.set(signature, { lastValid: 1, status: () => ({ err: how === 'ok' ? null : { InstructionError: [0, 'Custom'] }, confirmationStatus: 'confirmed', confirmations: 1 }) });
    return (await w.executor().resume(OWNER))!.explanation;
  };
  const [a, b, c] = ['1'.repeat(64), '2'.repeat(64), '3'.repeat(64)] as const;

  it('one sale: went through, or did not', async () => {
    expect(await leave([a], { [a]: 'ok' })).toBe('Your sale went through.');
    expect(await leave([a])).toBe('Your sale did not go through; nothing was sold.');
    expect(await leave([a], { [a]: 'failed' })).toBe('Your sale did not go through; nothing was sold.');
  });

  it('several: counted, in the singular and the plural', async () => {
    expect(await leave([a, b, c], { [a]: 'ok', [b]: 'ok' })).toBe('2 sales went through. 1 sale did not go through.');
  });

  it('closing and a sale left together: both are said, and neither as the other', async () => {
    expect(await leave([a], { [a]: 'ok' }, [account(5)])).toBe("You've already closed 1 account; 0 remain. Your sale went through.");
  });
});
