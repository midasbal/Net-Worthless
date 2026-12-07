// R1.8: the receipt data. The recorded `getTransaction` answers are of real public mainnet transactions (test/fixtures/helius,
// recorded by scripts/capture/receipts.mjs) and run through the real route, Helius client and reader.
import { describe, expect, it } from 'vitest';

import { createRpcCall, ReadError, type RpcCall } from '@client/account-reader';
import { readReceipt } from '@client/receipt-reader';
import { EXECUTION, EXPLORER_TX_URL } from '@core/constants';
import { buildReceipt, transactionRecordOf, type ReceiptInput, type TransactionRecord, type TransactionReport } from '@core/receipt';

import { makeApi } from './support/api';
import { loadFixture } from './support/fixtures';
import { addressFrom } from './support/token-bytes';

const FIXTURES = ['transaction-close', 'transaction-burn-close', 'transaction-failed'].map((name) => loadFixture('helius', name));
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
    expect(r).toMatchObject({ commitment: 'confirmed', complete: true, closedAccounts: 2, grossReturnedLamports: 3_002_280n, netChangeLamports: 2_997_082n, feeLamports: 5_198n, undone: [], balanceLamports: 7n });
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
    expect(r).toMatchObject({ closedAccounts: 0, grossReturnedLamports: 0n, netChangeLamports: -10_000n, feeLamports: 10_000n, complete: true });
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
    return { error, feeLamports: 5_000n, lamports: new Map([[OWNER, { before: 1_000_000n, after: 995_000n + 100n * BigInt(closes) }], ...accounts.map((a) => [a, { before: 100n, after: error === null ? 0n : 100n }] as const)]), tokensBefore: new Map(), tokensAfter: new Map() };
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
    expect([r.closedAccounts, r.grossReturnedLamports, r.netChangeLamports, r.feeLamports, r.complete]).toEqual([1, 100n, -9_900n, 10_000n, true]);
    expect(r.undone).toEqual([
      { account: acc(2), reason: 'why 2' },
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
      expect(build({ transactions: [tx(1, outcome)] })).toMatchObject({ complete: false, grossReturnedLamports: 0n, netChangeLamports: 0n });
    }
    expect(build({ transactions: [tx(1, 'expired')] }).complete).toBe(true);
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
    expect([r.complete, r.undone, r.balanceLamports]).toEqual([false, null, null]);
  });
});
