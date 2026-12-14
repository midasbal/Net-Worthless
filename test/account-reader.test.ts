// R1.1: the reader over recorded answers of three real wallets (fixtures recorded 2026-12-07 through the real route and Helius client),
// compared with the RPC's own jsonParsed count taken at the same time; and over crafted answers for pagination, a cursor that
// loops, the page cap, and every way an answer can be wrong. No address in any URL or log.
import { describe, expect, it } from 'vitest';

import { createRpcCall, ReadError, readWallet, type RpcCall } from '@client/account-reader';
import { READER } from '@core/constants';
import { bytesOfAddress } from '@core/solana';
import type { WalletReading } from '@core/wallet-reading';

import { loadFixture } from './support/fixtures';
import { readerOver, readRecorded, recordedAnswers, WALLETS, type WalletId } from './support/reader';
import { addressFrom, mintBytes, tokenAccountBytes, TOKEN } from './support/token-bytes';
import { START } from './support/upstream';

const oracle = (id: WalletId) => (loadFixture('helius', `oracle-${id}`).response.body as Record<string, number>);
const summary = (r: WalletReading) => ({ total: r.counts.total, spl: r.counts.byProgram.token, token2022: r.counts.byProgram['token-2022'], zeroBalance: r.counts.zeroBalance, frozen: r.counts.frozen, withheldFees: r.counts.withheldFees, closeAuthorities: r.counts.closeAuthorities, nativeSol: r.counts.nativeSol });
const oracleCounts = (id: WalletId) => {
  const { extensions: _extensions, ...counts } = oracle(id);
  void _extensions;
  return counts;
};

describe.each(['tidy', 'many', 't22'] as const)('the %s wallet, recorded', (id) => {
  it("the classifier's counts equal the RPC's own count of the same accounts", async () => {
    const { reading } = await readRecorded(id);
    expect(summary(reading)).toEqual(oracleCounts(id));
    expect(reading.counts.byCondition.unreadable).toBe(0);
    expect(reading.counts.byCondition['unknown-extension']).toBe(0);
    expect(reading.consistent).toBe(true);
    expect(reading.duplicates).toBe(0);
    expect(reading.notices).toEqual([]);
    expect(reading.ownerKind).toBe('wallet');
  });

  it('reads through our own route only: the same one URL, no address in it or in any log, and exactly the recorded upstream requests', async () => {
    const { urls, api, asked } = await readRecorded(id);
    expect(new Set(urls)).toEqual(new Set(['/api/rpc']));
    expect(api.logText()).not.toContain(WALLETS[id]);
    expect(asked.length).toBe(recordedAnswers(id).size);
    expect(new Set(asked).size).toBe(asked.length);
  });
});

describe('the many-accounts wallet (4mAeCB): the numbers of the R1.1 acceptance', () => {
  it('423 accounts (386 Token, 37 Token-2022), 249 with a zero balance, 4 frozen, 2 with withheld fees, no close authority', async () => {
    const { reading } = await readRecorded('many');
    expect(summary(reading)).toEqual({ total: 423, spl: 386, token2022: 37, zeroBalance: 249, frozen: 4, withheldFees: 2, closeAuthorities: 0, nativeSol: 0 });
  });

  it('their conditions: 247 closable, 1 frozen and empty, 1 blocked by withheld fees, 3 frozen holdings, 2 non-transferable', async () => {
    const { reading } = await readRecorded('many');
    expect(reading.counts.byCondition).toEqual({ 'closable-empty': 247, 'frozen-empty': 1, 'empty-blocked': 1, holding: 169, 'frozen-holding': 3, 'paused-holding': 0, 'non-transferable': 2, 'unknown-extension': 0, unreadable: 0 });
    const blocked = reading.accounts.filter((a) => a.condition.kind === 'empty-blocked');
    expect(blocked.map((a) => a.condition)).toEqual([{ kind: 'empty-blocked', reasons: ['withheld-fees'] }]);
    expect(blocked[0]?.accountExtensions.some((e) => e.kind === 'transferFeeAmount')).toBe(true);
  });

  it('every account has its lamports, exact, and a Token-2022 account carries the account extensions the RPC listed', async () => {
    const { reading } = await readRecorded('many');
    expect(reading.accounts.every((a) => a.lamports !== null && a.lamports > 0n)).toBe(true);
    const counts: Record<string, number> = {};
    for (const a of reading.accounts) for (const e of a.accountExtensions) counts[e.kind] = (counts[e.kind] ?? 0) + 1;
    expect(counts).toEqual({ immutableOwner: 37, transferFeeAmount: 6, transferHookAccount: 6, nonTransferableAccount: 2 });
  });

  it('is five mint reads of at most 100 addresses, the wallet first, plus one page per program', async () => {
    const { asked } = await readRecorded('many');
    const methods = asked.map((k) => (JSON.parse(k) as [string, unknown[]])[0]);
    expect(methods.filter((m) => m === 'getTokenAccountsByOwnerV2')).toHaveLength(2);
    const reads = asked.map((k) => JSON.parse(k) as [string, unknown[]]).filter(([m]) => m === 'getMultipleAccounts');
    expect(reads).toHaveLength(5);
    for (const [, params] of reads) expect((params[0] as string[]).length).toBeLessThanOrEqual(READER.addressesPerRead);
    expect(((reads[0]?.[1][0]) as string[])[0]).toBe(WALLETS.many);
  });
});

describe('the Token-2022 wallet (a stock token)', () => {
  it('shows a scaled-UI-amount holding with its hook, pausable and permanent-delegate mint, derived and marked, raw untouched', async () => {
    const { reading } = await readRecorded('t22');
    const stock = reading.accounts.find((a) => a.mintExtensions.some((e) => e.kind === 'scaledUiAmount'));
    expect(stock).toBeDefined();
    expect(stock?.condition.kind).toBe('holding');
    expect(stock?.mintExtensions.map((e) => e.kind)).toEqual(expect.arrayContaining(['scaledUiAmount', 'pausable', 'transferHook']));
    expect(stock?.display).toMatchObject({ basis: 'scaled-ui-amount', derived: true, at: START });
    expect(stock?.amount).toBeGreaterThan(0n);
    const delegate = stock?.flags.find((f) => f.kind === 'permanent-delegate');
    expect(delegate).toMatchObject({ reason: "The issuer can move or burn anyone's tokens of this mint at any time." });
    expect(stock?.mintExtensions).toContainEqual({ kind: 'permanentDelegate', delegate: delegate?.kind === 'permanent-delegate' ? delegate.delegate : null });
    expect(stock?.mintExtensions.find((e) => e.kind === 'transferHook')).toMatchObject({ kind: 'transferHook', programId: null }); // this issuer sets no hook program
    expect(stock?.mintExtensions.find((e) => e.kind === 'pausable')).toMatchObject({ paused: false });
  });
});

describe('pages and cursors (crafted answers over the real reader)', () => {
  const entry = (n: number) => ({ pubkey: addressFrom(300 + n), account: { lamports: '2039280', owner: TOKEN, data: [Buffer.from(tokenAccountBytes({ mint: addressFrom(5), owner: addressFrom(6), amount: 0n })).toString('base64'), 'base64'] } });
  const OWNER = addressFrom(6);
  const mint = { lamports: '1', owner: TOKEN, data: [Buffer.from(mintBytes({ decimals: 6 })).toString('base64'), 'base64'] };
  const owner = { lamports: '5000000', owner: '11111111111111111111111111111111', data: ['', 'base64'] };
  const KEY = (n: number) => `${'1'.repeat(30)}${String(n).padStart(4, '1')}`;
  const clock = { now: () => START };
  function rpcOver(pages: (program: string, key: string | undefined, n: number) => { slot: number; accounts: unknown[]; next: string | null }): { rpc: RpcCall; calls: Record<string, unknown>[] } {
    const calls: Record<string, unknown>[] = [];
    const seen: Record<string, number> = {};
    const rpc: RpcCall = async (body) => {
      calls.push(body);
      if (body['method'] === 'getTokenAccountsByOwnerV2') {
        const program = String(body['program']);
        seen[program] = (seen[program] ?? 0) + 1;
        const p = pages(program, body['paginationKey'] as string | undefined, seen[program] ?? 0);
        return { context: { slot: p.slot }, value: { accounts: p.accounts, paginationKey: p.next } };
      }
      return { value: (body['addresses'] as string[]).map((a, i) => (a === OWNER && i === 0 ? owner : a === addressFrom(5) ? mint : null)) };
    };
    return { rpc, calls };
  }

  it('follows the cursor to its end, one request per page, and records every slot; slots that differ are not a change', async () => {
    const { rpc, calls } = rpcOver((program, key, n) => (program === 'token' ? { slot: 100 + n, accounts: [entry(n * 2), entry(n * 2 + 1)], next: n < 3 ? KEY(n) : null } : { slot: 200, accounts: [], next: null }));
    const reading = await readWallet(OWNER, { rpc, clock });
    expect(reading.counts.total).toBe(6);
    expect(reading.pages).toEqual([{ program: 'token', pages: 3, slots: [101, 102, 103], outOfOrder: false, truncated: false }, { program: 'token-2022', pages: 1, slots: [200], outOfOrder: false, truncated: false }]);
    expect([reading.consistent, reading.notices]).toEqual([true, []]);
    const keys = calls.filter((c) => c['method'] === 'getTokenAccountsByOwnerV2' && c['program'] === 'token').map((c) => c['paginationKey']);
    expect(keys).toEqual([undefined, KEY(1), KEY(2)]);
  });

  it.each([
    ['an account from an earlier page appears again', () => [entry(5)]],
    ['a later page starts below where the earlier one ended', (n: number) => (n === 1 ? [entry(5), entry(6)] : [entry(2)])],
  ])('says the wallet changed when %s', async (_name, pageOf) => {
    const { rpc } = rpcOver((program, _key, n) => (program === 'token' ? { slot: 1, accounts: pageOf(n), next: n < 2 ? KEY(n) : null } : { slot: 1, accounts: [], next: null }));
    const reading = await readWallet(OWNER, { rpc, clock });
    expect([reading.consistent, reading.notices]).toEqual([false, ['The wallet changed while it was being read; read it again to be sure.']]);
  });

  it('every recorded page is in address-byte order, and a real cursor is the last address plus one (keyset paging)', () => {
    const body = JSON.parse(String(loadFixture('helius', 'accounts-v2-many-limit100-page1').response.bodyText)) as { result: { value: { accounts: { pubkey: string }[]; paginationKey: string } } };
    const asNumber = (a: string) => BigInt(`0x${Buffer.from(bytesOfAddress(a)).toString('hex')}`);
    const keys = body.result.value.accounts.map((a) => asNumber(a.pubkey));
    expect(keys.every((k, i) => i === 0 || (keys[i - 1] as bigint) < k)).toBe(true);
    expect(asNumber(body.result.value.paginationKey)).toBe((keys.at(-1) as bigint) + 1n);
  });

  it('stops at the page cap and says the wallet is bigger than what it read', async () => {
    const { rpc, calls } = rpcOver((program, _key, n) => (program === 'token' ? { slot: 1, accounts: [entry(n)], next: KEY(n) } : { slot: 1, accounts: [], next: null }));
    const reading = await readWallet(OWNER, { rpc, clock });
    expect(calls.filter((c) => c['method'] === 'getTokenAccountsByOwnerV2' && c['program'] === 'token')).toHaveLength(READER.maxPagesPerProgram);
    expect(reading.pages[0]).toMatchObject({ program: 'token', pages: READER.maxPagesPerProgram, truncated: true });
    expect(reading.counts.total).toBe(READER.maxPagesPerProgram);
    expect(reading.notices).toEqual([expect.stringMatching(/more than the maximum Token accounts/)]);
  });

  it('a page with no accounts but a cursor is followed (the provider may return fewer than the limit); an account on two pages is kept once', async () => {
    const { rpc } = rpcOver((program, _key, n) => (program === 'token' ? { slot: 1, accounts: n === 1 ? [] : [entry(1)], next: n < 3 ? KEY(n) : null } : { slot: 1, accounts: [], next: null }));
    const reading = await readWallet(OWNER, { rpc, clock });
    expect([reading.counts.total, reading.duplicates]).toEqual([1, 1]);
  });

  it('a cursor that does not move is refused, not followed for ever', async () => {
    const { rpc } = rpcOver((program) => ({ slot: 1, accounts: [], next: program === 'token' ? KEY(1) : null }));
    await expect(readWallet(OWNER, { rpc, clock })).rejects.toMatchObject({ code: 'bad_answer' });
  });

  it('a mint the answer left out makes its accounts unreadable and nothing else', async () => {
    const { rpc } = rpcOver((program) => ({ slot: 1, accounts: program === 'token' ? [entry(1)] : [], next: null }));
    const lost: RpcCall = async (body) => (body['method'] === 'getMultipleAccounts' ? { value: [owner, null] } : rpc(body));
    const reading = await readWallet(OWNER, { rpc: lost, clock });
    expect(reading.accounts[0]?.condition).toEqual({ kind: 'unreadable', reason: 'mint-missing' });
  });

  it.each([
    ['an answer that is not an object', () => 'x'],
    ['a page without a slot', () => ({ value: { accounts: [], paginationKey: null } })],
    ['accounts with data in another encoding', () => ({ context: { slot: 1 }, value: { accounts: [{ pubkey: addressFrom(1), account: { lamports: '1', owner: TOKEN, data: ['AA', 'base58'] } }], paginationKey: null } })],
    ['lamports that are not a u64 string', () => ({ context: { slot: 1 }, value: { accounts: [{ pubkey: addressFrom(1), account: { lamports: '-5', owner: TOKEN, data: ['', 'base64'] } }], paginationKey: null } })],
    ['lamports with a leading zero', () => ({ context: { slot: 1 }, value: { accounts: [{ pubkey: addressFrom(1), account: { lamports: '05', owner: TOKEN, data: ['', 'base64'] } }], paginationKey: null } })],
  ])('%s is bad_answer', async (_name, page) => {
    const rpc: RpcCall = async () => page();
    await expect(readWallet(OWNER, { rpc, clock })).rejects.toMatchObject({ code: 'bad_answer' });
  });

  it('a getMultipleAccounts answer of the wrong length is bad_answer', async () => {
    const { rpc } = rpcOver((program) => ({ slot: 1, accounts: program === 'token' ? [entry(1)] : [], next: null }));
    const short: RpcCall = async (body) => (body['method'] === 'getMultipleAccounts' ? { value: [owner] } : rpc(body));
    await expect(readWallet(OWNER, { rpc: short, clock })).rejects.toMatchObject({ code: 'bad_answer' });
  });

  it('an address that is not an address is refused before any request', async () => {
    const calls: unknown[] = [];
    await expect(readWallet('not-an-address', { rpc: async (b) => void calls.push(b), clock })).rejects.toMatchObject({ code: 'invalid_address' });
    expect(calls).toEqual([]);
  });
});

describe('the transport to our own API', () => {
  it('an answer over the size cap is refused as bad_answer', async () => {
    const rpc = createRpcCall({ fetch: async () => new Response(new Uint8Array(READER.maxAnswerBytes + 1)) });
    await expect(rpc({})).rejects.toMatchObject({ code: 'bad_answer' });
  });

  it('an API error becomes a ReadError with the typed code and nothing else; a network failure and a non-JSON answer are fixed codes', async () => {
    const failing = (response: () => Promise<Response>) => createRpcCall({ fetch: response });
    const limited = failing(async () => new Response(JSON.stringify({ error: { code: 'rate_limited', message: 'secret words' } }), { status: 429 }));
    await expect(limited({ method: 'getBlockHeight' })).rejects.toMatchObject({ code: 'api_error', apiCode: 'rate_limited' });
    await expect(failing(async () => Promise.reject(new TypeError('connect ECONNREFUSED 1.2.3.4')))({})).rejects.toMatchObject({ code: 'network' });
    await expect(failing(async () => new Response('<html>', { status: 200 }))({})).rejects.toMatchObject({ code: 'bad_answer' });
    await expect(failing(async () => new Response('{}', { status: 200 }))({})).rejects.toMatchObject({ code: 'bad_answer' });
    await expect(failing(async () => new Response('{"error":{}}', { status: 502 }))({})).rejects.toMatchObject({ code: 'api_error' });
    const error = await limited({}).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ReadError);
    expect(String((error as Error).message)).not.toMatch(/secret/);
  });

  it('a failed page fails the whole reading: there is no partial reading except the documented page cap', async () => {
    const world = readerOver(new Map());
    await expect(readWallet(WALLETS.tidy, { rpc: world.rpc, clock: world.clock })).rejects.toMatchObject({ code: 'api_error' });
  });
});

describe('progress while paging', () => {
  it('says how many token accounts have arrived after each page, up to all of them', async () => {
    const world = readerOver(recordedAnswers('many'));
    const arrived: number[] = [];
    const reading = await readWallet(WALLETS.many, { rpc: world.rpc, clock: world.clock, onPage: (n) => arrived.push(n) });
    expect(arrived).toHaveLength(reading.pages.reduce((sum, page) => sum + page.pages, 0));
    expect(arrived).toEqual([...arrived].sort((a, b) => a - b));
    expect(arrived.at(-1)).toBe(423);
  });
});
