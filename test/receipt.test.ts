// R1.8: the receipt data. The recorded `getTransaction` answers are of real public mainnet transactions (test/fixtures/helius,
// recorded by scripts/capture/receipts.mjs) and run through the real route, Helius client and reader.
import { describe, expect, it } from 'vitest';

import { createRpcCall, ReadError, type RpcCall } from '@client/account-reader';
import { readReceipt } from '@client/receipt-reader';
import { EXECUTION, EXPLORER_TX_URL, PROGRAM_IDS, WRAPPED_SOL_MINT } from '@core/constants';
import { RECEIPT_TEXT, REFUSAL_TEXT, RUN_TEXT } from '@core/copy/run';
import { createReceiptJournal, RECEIPT_KEY } from '@core/receipt-journal';
import type { UntrustedText } from '@core/untrusted-text';
import { buildReceipt, transactionRecordOf, type ReceiptInput, type TransactionRecord, type TransactionReport } from '@core/receipt';

import { makeApi } from './support/api';
import { memory } from './support/execution-world';
import { loadFixture } from './support/fixtures';
import { addressFrom } from './support/token-bytes';

const FIXTURES = ['transaction-close', 'transaction-burn-close', 'transaction-failed', 'transaction-swap'].map((name) => loadFixture('helius', name));
const bySignature = new Map(FIXTURES.map((f) => [(f.provenance.requestBody as { params: [string] }).params[0], f]));

/** Our own route over the recorded answers; `getBalance` and the account reads are answered here. */
function recorded() {
  const api = makeApi({
    helius: (body) => {
      if (body.method === 'getTransaction') {
        const fixture = bySignature.get(String(body.params[0]));
        // Asked with the parameters it was recorded with.
        expect(body.params).toEqual((fixture?.provenance.requestBody as { params: unknown[] }).params);
        return { status: 200, headers: {}, bodyText: fixture?.response.bodyText ?? JSON.stringify(fixture?.response.body) };
      }
      const value = body.method === 'getBalance' ? 7 : (body.params[0] as string[]).map(() => null);
      return { status: 200, body: { jsonrpc: '2.0', id: 1, result: { context: { slot: 1 }, value } } };
    },
  });
  return createRpcCall({ fetch: (_url, init) => api.routes.rpc(new Request('https://app.test/api/rpc', { ...init, headers: { 'content-type': 'application/json', host: 'app.test' } })) });
}

const CLOSE = {
  signature: '3g8ebXFkQp1qCf93Ffh4qGNPUePHBDCPwBE7Zu6Jczq86kwbo1r3AUifZNqBVpgEtd8dS4pp8ZuNKjGgnpUC5b4Z',
  owner: '6PaUbf5S8xVPzDR5QCiz8TPaP5qgrA8VpvmS22bMyauH',
  accounts: ['HVfSFGZvt6ZPd8uqcRcoPdsQ4mDYPHfMikRXj1FyKXN3', 'Bi8oQootW8D5ukoTyNC6Aop9b7atDzPMK8NJYJu3WtaY'],
};
const BURN = {
  signature: '5HLMCTDSVCjbxaRRzv3EHpZCTTpv5CERqt5aRhu3GtyZhG4ankoDmUZzoQtYyip32pL7sh2Cn73ycmjyYELjYdpt',
  owner: '3kVNBfnMuByqEzLKAQRByCuWbsHxfchZCQf1uTAUqoip',
  accounts: ['CZYdQREsKVEX9R3K8shmjNE3R6j32qEUDsjk1NDCK1Bv', 'DBLmXfcMbUKNovvfxyaz5HZS9nqSeGoSZUvDLPamdooE', 'DkMU5cXLiaS1fCRB2xYTVXyuvpygWGAUzD7khBiKFRDS', 'DpK1gSwf8s5mewJ1bLs3fvRtjhXwJgWr2gB2uhLGyzpL', 'DXoVEDEKmoL2MZurRip3F2Jq8ZboDRHXCP2AzNvMhXUu', 'Fb2um4TcbnaQyRV6YQkw3ypVLdYCfEFafqoTqZzUYoHq', 'G2fXbWurZ9hHXok4V6LxSj9MyanTpToFMDAY7cwwjfHS', 'D7ShSbRtLY29FjvDEyBjYionXtQpEKTLiSxcubQrYxPT', 'EVjVj8kZpsnrvR8vRxpyhcwR3WyPqBCvCbXxtsA8dwKc'],
};
const FAILED = { signature: '4jyZh3cj5Ynfxvj9Hjv6U2eahuxkcUTCo9njrsog2dn8VZQgUaDjEyehWjHa1Jx3Nz25Lvvp4gDhxidut33n4itu', owner: '2ErXxxm9cVTRiUoqiXqwCwyc3A5PKDJS7VhMTfPYhKti', accounts: ['4ZYg9MH8dts3o2oWusScyGfvrigVpwwTf4AkRgcoC126'] };

const report = (of: { signature: string; accounts: readonly string[] }, purpose: TransactionReport['purpose'] = 'close', outcome: TransactionReport['outcome'] = 'confirmed'): TransactionReport => ({ outcome, purpose, accounts: of.accounts, signature: of.signature, explanation: 'as the run saw it' });
const receiptOf = (of: typeof CLOSE, purpose?: TransactionReport['purpose'], outcome?: TransactionReport['outcome']) =>
  readReceipt({ owner: of.owner, transactions: [report(of, purpose, outcome)], planned: of.accounts, leftOut: [] }, { rpc: recorded(), sleep: async () => {} });

describe('over recorded transactions', () => {
  it('two closes: gross is what the closed accounts held, net is the payer’s change, and they differ by the fee', async () => {
    const r = await receiptOf(CLOSE);
    expect(r).toMatchObject({ commitment: 'confirmed', figuresComplete: true, closedAccounts: 2, grossReturnedLamports: 3_002_280n, netChangeLamports: 2_997_082n, feeLamports: 5_198n, undone: [], balanceLamports: 7n });
    expect(r.transactions[0]).toMatchObject({ outcome: 'confirmed', verified: true, explorerUrl: `${EXPLORER_TX_URL}${CLOSE.signature}`, burned: [] });
    expect(r.transactions[0]?.closed.map((c) => c.lamports)).toEqual([1_488_440n, 1_513_840n]);
  });

  it('nine burn-and-closes: the amounts burned are what the accounts held before', async () => {
    const r = await receiptOf(BURN, 'burn-close');
    expect([r.closedAccounts, r.grossReturnedLamports, r.netChangeLamports, r.feeLamports]).toEqual([9, 9n * 1_513_840n, 9n * 1_513_840n - 20_000n, 20_000n]);
    expect(r.transactions[0]?.burned.map((b) => b.rawAmount)).toEqual([215_022_829n, 34_225_930n, 75_581_849n, 309_338_371n, 23_370_298n, 52_090_180n, 15_699_374n, 10_029_372n, 20_164_495n]);
    expect(r.transactions[0]?.burned.every((b) => b.mint.length > 30 && b.decimals >= 0)).toBe(true);
  });

  it('a failed transaction: nothing closed, and the fee is the whole net change', async () => {
    const r = await receiptOf(FAILED, 'close', 'failed');
    expect(r).toMatchObject({ closedAccounts: 0, grossReturnedLamports: 0n, netChangeLamports: -10_000n, feeLamports: 10_000n, figuresComplete: true });
  });

  it('an answer for another signature is not believed', () => {
    const body = JSON.parse(FIXTURES[0]?.response.bodyText ?? JSON.stringify(FIXTURES[0]?.response.body)) as { result: unknown };
    expect(transactionRecordOf(body.result, BURN.signature)).toBeNull();
  });
});

describe('the rules', () => {
  const OWNER = addressFrom(1);
  const acc = (n: number) => addressFrom(100 + n);
  const record = (accounts: readonly string[], error: unknown = null): TransactionRecord => {
    const closes = error === null ? accounts.length : 0;
    return { error, feeLamports: 5_000n, lamports: new Map([[OWNER, { before: 1_000_000n, after: 995_000n + 100n * BigInt(closes) }], ...accounts.map((a) => [a, { before: 100n, after: error === null ? 0n : 100n }] as const)]), tokensBefore: new Map(), tokensAfter: new Map(), feePayer: OWNER, programs: [], route: null };
  };
  const tx = (n: number, outcome: TransactionReport['outcome'], signature: string | null = `s${n}`): TransactionReport => ({ outcome, purpose: 'close', accounts: [acc(n)], signature, explanation: `why ${n}` });
  const build = (over: Partial<ReceiptInput>) => buildReceipt({ owner: OWNER, transactions: [], records: new Map(), planned: [], leftOut: [], present: new Set(), balanceLamports: null, ...over });

  it('a partly confirmed run: only what the chain recorded is counted, and the rest is listed with its reason', () => {
    const r = build({
      transactions: [tx(1, 'confirmed'), tx(2, 'failed'), tx(3, 'expired'), tx(4, 'not-signed', null)],
      records: new Map([['s1', record([acc(1)])], ['s2', record([acc(2)], 'X')]]),
      planned: [1, 2, 3, 4, 5].map(acc),
      leftOut: [{ account: acc(6), reason: 'frozen' }],
      present: new Set([2, 3, 4, 5, 6].map(acc)),
    });
    expect([r.closedAccounts, r.grossReturnedLamports, r.netChangeLamports, r.feeLamports, r.figuresComplete]).toEqual([1, 100n, -9_900n, 10_000n, true]);
    expect(r.undone).toEqual([
      // For one that ran and failed, the reason is read from its own record, not from what the run remembered.
      { account: acc(2), reason: RUN_TEXT.ranAndFailed('') },
      { account: acc(3), reason: 'why 3' },
      { account: acc(4), reason: 'why 4' },
      { account: acc(5), reason: 'The run stopped before it got to this one.' },
      { account: acc(6), reason: 'frozen' },
    ]);
  });

  it('a record that exists overrules an "expired"', () => {
    const r = build({ transactions: [tx(1, 'expired')], records: new Map([['s1', record([acc(1)])]]) });
    expect(r.transactions[0]).toMatchObject({ outcome: 'confirmed', explanation: "The network's record shows it did go through." });
    expect(r.closedAccounts).toBe(1);
  });

  it('what ran, or may have, but cannot be read adds nothing and makes it incomplete', () => {
    for (const outcome of ['confirmed', 'failed', 'unresolved'] as const) {
      expect(build({ transactions: [tx(1, outcome)] })).toMatchObject({ figuresComplete: false, grossReturnedLamports: 0n, netChangeLamports: 0n });
    }
    expect(build({ transactions: [tx(1, 'expired')] }).figuresComplete).toBe(true);
    expect(build({ present: null }).undone).toBeNull();
  });

  it('an account that is there again after being closed is not work left undone', () => {
    expect(build({ transactions: [tx(1, 'confirmed')], records: new Map([['s1', record([acc(1)])]]), planned: [acc(1)], present: new Set([acc(1)]) }).undone).toEqual([]);
  });

  it('a sale: what left the account is "sold", and nothing is claimed about what it fetched', () => {
    const held = new Map([[acc(1), { mint: 'M', amount: 50n, decimals: 2 }]]);
    const left = new Map([[acc(1), { mint: 'M', amount: 20n, decimals: 2 }]]);
    const r = build({ transactions: [{ ...tx(1, 'confirmed'), purpose: 'swap' }], records: new Map([['s1', { ...record([acc(1)]), lamports: record([acc(1)], 'keeps lamports').lamports, tokensBefore: held, tokensAfter: left }]]) });
    expect(r.transactions[0]).toMatchObject({ sold: [{ account: acc(1), mint: 'M', rawAmount: 30n, decimals: 2 }], burned: [], closed: [] });
    expect(r.grossReturnedLamports).toBe(0n);
  });
});

describe('reading it', () => {
  it('names what left by CoinGecko\u2019s symbol, asked at reading time; a failed lookup leaves the mints', async () => {
    const asked: (readonly string[])[] = [];
    const input = { owner: BURN.owner, transactions: [report(BURN, 'burn-close')], planned: [], leftOut: [] };
    const named = await readReceipt(input, { rpc: recorded(), sleep: async () => {}, symbols: async (mints) => (asked.push(mints), new Map(mints.map((m) => [m, 'SYM' as UntrustedText]))) });
    expect(new Set(named.transactions[0]?.burned.map((b) => b.symbol))).toEqual(new Set(['SYM']));
    expect(asked[0]).toEqual([...new Set(named.transactions[0]?.burned.map((b) => b.mint))]);
    const unnamed = await readReceipt(input, { rpc: recorded(), sleep: async () => {}, symbols: () => Promise.reject(new ReadError('network')) });
    expect(new Set(unnamed.transactions[0]?.burned.map((b) => b.symbol))).toEqual(new Set([null]));
  });

  it('a confirmed record that trails is asked for a few times; any other signature once; a failed read is a gap', async () => {
    const asked: string[] = [];
    const sleeps: number[] = [];
    const rpc: RpcCall = async (body) => {
      asked.push(String(body['signature'] ?? body['method']));
      if (body['method'] === 'getTransaction') return null;
      throw new ReadError('network');
    };
    const transactions: TransactionReport[] = [report(CLOSE), report(BURN, 'burn-close', 'expired')];
    const r = await readReceipt({ owner: CLOSE.owner, transactions, planned: CLOSE.accounts, leftOut: [] }, { rpc, sleep: async (ms) => void sleeps.push(ms) });
    expect(asked.filter((a) => a === CLOSE.signature)).toHaveLength(EXECUTION.receiptReads);
    expect(asked.filter((a) => a === BURN.signature)).toHaveLength(1);
    expect(sleeps).toEqual(Array(EXECUTION.receiptReads - 1).fill(EXECUTION.receiptReadMs));
    expect([r.figuresComplete, r.undone, r.balanceLamports]).toEqual([false, null, null]);
  });
});

// ---- R5.1: the receipt as a whole ----------------------------------------------------------------------------------

describe('R5.1: standing, reasons and figures from the chain', () => {
  const OWNER = addressFrom(1);
  const acc = (n: number) => addressFrom(100 + n);
  /** A landed close of one account holding 100 lamports, with whatever fee the chain says was paid (test-input). */
  const landed = (account: string, over: Partial<TransactionRecord> = {}, fee = 5_000n): TransactionRecord => ({
    ...{ error: null, feeLamports: fee, lamports: new Map([[OWNER, { before: 1_000_000n, after: 1_000_100n - fee }], [account, { before: 100n, after: 0n }]]) },
    ...{ tokensBefore: new Map(), tokensAfter: new Map(), feePayer: OWNER, programs: [], route: null },
    ...over,
  });
  const tx = (n: number, outcome: TransactionReport['outcome'], purpose: TransactionReport['purpose'] = 'close'): TransactionReport => ({ outcome, purpose, accounts: [acc(n)], signature: outcome === 'not-signed' ? null : `s${n}`, explanation: `why ${n}` });
  const build = (over: Partial<ReceiptInput>) => buildReceipt({ owner: OWNER, transactions: [], records: new Map(), planned: [], leftOut: [], present: new Set(), balanceLamports: null, ...over });

  it('gross is what the closed accounts held and net the wallet\u2019s change, each with its one sentence (A12)', () => {
    const r = build({ transactions: [tx(1, 'confirmed')], records: new Map([['s1', landed(acc(1))]]) });
    expect([r.grossReturnedLamports, r.netChangeLamports, r.status, r.headline]).toEqual([100n, -4_900n, 'complete', RECEIPT_TEXT.headline.complete]);
    expect(r.definitions).toEqual({ gross: RECEIPT_TEXT.gross, net: RECEIPT_TEXT.net });
  });

  it('shows the fee the chain says was paid, whatever was planned (a wallet may raise the price)', () => {
    // Planned 5,000; the record says 41,000.
    const r = build({ transactions: [tx(1, 'confirmed')], records: new Map([['s1', landed(acc(1), {}, 41_000n)]]) });
    expect([r.feeLamports, r.transactions[0]?.feeLamports, r.netChangeLamports]).toEqual([41_000n, 41_000n, -40_900n]);
  });

  it('one failure and one request never sent: partial, never a success, with each said', () => {
    const failed = landed(acc(2), { error: { InstructionError: [1, { Custom: 11 }] }, programs: [PROGRAM_IDS.computeBudget, PROGRAM_IDS.token], lamports: new Map([[OWNER, { before: 1_000_000n, after: 995_000n }], [acc(2), { before: 100n, after: 100n }]]) });
    const r = build({ transactions: [tx(1, 'confirmed'), tx(2, 'failed'), tx(3, 'not-signed')], records: new Map([['s1', landed(acc(1))], ['s2', failed]]), planned: [1, 2, 3].map(acc), present: new Set([2, 3].map(acc)) });
    expect(r.transactions.map((t) => t.standing)).toEqual(['landed', 'failed', 'never-sent']);
    expect([r.status, r.headline, r.closedAccounts]).toEqual(['partial', RECEIPT_TEXT.headline.partial, 1]);
    expect(r.undone).toEqual([
      { account: acc(2), reason: RUN_TEXT.ranAndFailed(`${REFUSAL_TEXT.holdsTokens} `) },
      { account: acc(3), reason: 'why 3' },
    ]);
  });

  it('a request declined and then signed again is not a shortfall', () => {
    const declined = tx(1, 'not-signed');
    const r = build({ transactions: [declined, tx(1, 'confirmed')], records: new Map([['s1', landed(acc(1))]]), planned: [acc(1)] });
    expect([r.status, r.transactions.length]).toEqual(['complete', 2]);
  });

  it('unknown outranks everything, and is counted neither way', () => {
    const r = build({ transactions: [tx(1, 'confirmed'), tx(2, 'unresolved')], records: new Map([['s1', landed(acc(1))]]) });
    expect([r.status, r.transactions[1]?.standing, r.grossReturnedLamports, r.feeLamports]).toEqual(['unknown', 'unknown', 100n, 5_000n]);
    expect(build({}).status).toBe('nothing');
  });

  it('a record somebody else paid for is not this wallet\u2019s', () => {
    const r = build({ transactions: [tx(1, 'confirmed')], records: new Map([['s1', landed(acc(1), { feePayer: addressFrom(9) })]]) });
    expect([r.transactions[0]?.verified, r.grossReturnedLamports, r.status]).toEqual([false, 0n, 'unknown']);
  });

  it('a sale: proceeds are the route\u2019s output, not the SOL change; the quote is the route\u2019s own; names come from CoinGecko', () => {
    // The wallet already had a wrapped-SOL account holding 3,000 + 7,000 lamports, which the sale\u2019s cleanup closes.
    const wrapped = acc(50);
    const record = landed(acc(1), {
      lamports: new Map([[OWNER, { before: 1_000_000n, after: 1_000_000n - 5_000n + 800_000n + 10_000n }], [acc(1), { before: 100n, after: 100n }], [wrapped, { before: 10_000n, after: 0n }]]),
      tokensBefore: new Map([[acc(1), { mint: 'M', amount: 50n, decimals: 2 }], [wrapped, { mint: WRAPPED_SOL_MINT, amount: 7_000n, decimals: 9 }]]),
      tokensAfter: new Map([[acc(1), { mint: 'M', amount: 0n, decimals: 2 }]]),
      route: { inAmount: 50n, quotedOutAmount: 805_000n, slippageBps: 100, steps: 1, destinationMint: WRAPPED_SOL_MINT },
    });
    const r = build({ transactions: [tx(1, 'confirmed', 'swap')], records: new Map([['s1', record]]), symbols: new Map([['M', 'EMM' as UntrustedText]]) });
    expect(r.transactions[0]).toMatchObject({
      received: { lamports: 800_000n, unwrappedLamports: 10_000n, note: RECEIPT_TEXT.unwrapped('0.00001') },
      quoted: { lamports: 805_000n, minimumLamports: 796_950n },
      sold: [{ rawAmount: 50n, symbol: 'EMM' }],
      walletChangeLamports: 805_000n,
    });
    // A route that pays in another token: nothing is claimed about SOL received.
    const other = build({ transactions: [tx(1, 'confirmed', 'swap')], records: new Map([['s1', { ...record, route: { ...record.route!, destinationMint: acc(7) } }]]) });
    expect([other.transactions[0]?.received, other.transactions[0]?.quoted, other.transactions[0]?.sold.length]).toEqual([null, null, 1]);
  });

  it('reads a real landed swap: its route and what left, and no SOL for a swap into another token', async () => {
    const signature = (loadFixture('helius', 'transaction-swap').provenance.requestBody as { params: [string] }).params[0];
    const record = transactionRecordOf(await recorded()({ method: 'getTransaction', signature }), signature)!;
    expect(record.route).toMatchObject({ inAmount: 296_501n, quotedOutAmount: 152_325_267n, slippageBps: 50 });
    expect(record.route?.destinationMint).not.toBe(WRAPPED_SOL_MINT);
  });
});

describe('R5.1: the journal that survives a reload', () => {
  const entry = (signature: string | null) => ({ signature, purpose: 'close' as const, accounts: ['a'], lastValidBlockHeight: 7, unsent: null });

  it('keeps names of transactions only, replaces by signature, and an edited or foreign record reads as none', () => {
    const store = memory();
    const journal = createReceiptJournal(store);
    journal.add('o', [entry('s1')], ['a']);
    journal.add('o', [{ ...entry('s1'), lastValidBlockHeight: null, unsent: 'refused' }]);
    expect(journal.read('o')).toEqual({ planned: ['a'], entries: [{ ...entry('s1'), unsent: 'refused' }] });
    expect(store.data.get(RECEIPT_KEY)).not.toMatch(/outcome|explanation|lamports|confirmed/);
    for (const bad of ['{', JSON.stringify({ version: 1, owners: { o: { planned: [], entries: [{ ...entry('s1'), outcome: 'confirmed' }] } } })]) {
      store.data.set(RECEIPT_KEY, bad);
      expect(journal.read('o')).toEqual({ planned: [], entries: [] });
    }
    store.broken = true;
    expect(() => journal.add('o', [entry('s2')])).not.toThrow();
  });
});

