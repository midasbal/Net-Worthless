import { describe, expect, it } from 'vitest';

import { UPSTREAM } from '@core/constants';
import { createHeliusClient } from '@server/clients/helius';
import { scrub } from '@server/redact';

import { fixtureStep, testIo, timeoutError, type Step } from './support/upstream';

const KEY = 'test-helius-key-not-real-0123456789';
const TIDY = 'GfE9RfiszsSiXiryNM4JsuncczLoCGHqCFod2gK1kwCk';
const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const SIGNATURE = '5UDHuWsommHxdb2XbVyHvYM4GgiPhEBWKJcamgw6J9nNJn8XrBodUt1pNxRxyzti6YvUqfNuJTsvYqfGy6kXD67L';
const make = (steps: Parameters<typeof testIo>[0], random = 0.5) => {
  const t = testIo(steps, { random });
  return { t, helius: createHeliusClient({ apiKey: KEY, io: t.io }) };
};
const fx = (name: string) => fixtureStep('helius', name);

const PAGE_OPTIONS = { encoding: 'base64', commitment: 'confirmed', limit: 1000, withContext: true };
const page = (helius: ReturnType<typeof make>['helius'], owner = TIDY, program = TOKEN) => helius.call('getTokenAccountsByOwnerV2', [owner, { programId: program }, PAGE_OPTIONS]);
interface PageBody {
  result: { value: { accounts: { pubkey: unknown; account: Record<string, unknown> }[]; paginationKey: unknown } };
}
const withBody = (name: string, change: (body: PageBody) => void): Step => {
  const body = JSON.parse(String(fx(name).response.bodyText)) as PageBody;
  change(body);
  return { status: 200, body };
};

describe('Helius client: the recorded answers', () => {
  it('parses the recorded V2 pages (the tidy, many-accounts and Token-2022 wallets) and sends one POST JSON-RPC with the key only in the URL', async () => {
    const { t, helius } = make([fx('accounts-v2-tidy-spl')]);
    const answer = await page(helius);
    expect(answer.value.accounts).toHaveLength(14);
    expect(answer.value.paginationKey).toBeNull();
    expect(answer.context.slot).toBeGreaterThan(0);
    expect(answer.value.accounts[0]?.account.data[1]).toBe('base64');
    expect(typeof answer.value.accounts[0]?.account.lamports).toBe('bigint');
    const call = t.calls[0];
    expect(call?.method).toBe('POST');
    expect(call?.url).toBe(`${UPSTREAM.helius.origin}/?api-key=${KEY}`);
    expect(JSON.parse(call?.body ?? '{}')).toMatchObject({ jsonrpc: '2.0', method: 'getTokenAccountsByOwnerV2', params: [TIDY, { programId: TOKEN }, PAGE_OPTIONS] });
    expect(call?.body).not.toContain(KEY);
    for (const [name, count] of [['accounts-v2-many-spl', 386], ['accounts-v2-many-t22', 37], ['accounts-v2-t22-spl', 8], ['accounts-v2-tidy-t22', 5]] as const) {
      expect((await page(make([fx(name)]).helius)).value.accounts, name).toHaveLength(count);
    }
  });

  it('parses a real cursor: a page of 100 comes with a paginationKey', async () => {
    const answer = await page(make([fx('accounts-v2-many-limit100-page1')]).helius);
    expect(answer.value.accounts).toHaveLength(100);
    expect(answer.value.paginationKey).toMatch(/^[1-9A-HJ-NP-Za-km-z]{32,64}$/);
  });

  it('parses the recorded simulations (success, custom error 17, custom error 35) and the recorded getTransaction', async () => {
    const ok = await make([fx('sim-success-close-empty-spl')]).helius.call('simulateTransaction', ['tx']);
    expect(ok.value).toMatchObject({ err: null, unitsConsumed: 120 });
    const frozen = await make([fx('sim-error-17-frozen-burn-close')]).helius.call('simulateTransaction', ['tx']);
    expect(JSON.stringify(frozen.value.err)).toContain('"Custom":17');
    const withheld = await make([fx('sim-error-35-withheld-fee-close')]).helius.call('simulateTransaction', ['tx']);
    expect(JSON.stringify(withheld.value.err)).toContain('"Custom":35');
    const tx = await make([fx('transaction-swap')]).helius.call('getTransaction', [SIGNATURE, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0 }]);
    expect(tx?.meta?.err).toBeNull();
    expect(tx?.slot).toBeGreaterThan(0);
  });

  it('parses the other recorded reads: balance, blockhash, block height, signature status, multiple accounts and the priority-fee estimate', async () => {
    expect((await make([fx('rpc-getbalance')]).helius.call('getBalance', [TIDY])).value).toBe(23_760_001n);
    expect((await make([fx('rpc-getlatestblockhash')]).helius.call('getLatestBlockhash', [])).value).toMatchObject({ lastValidBlockHeight: 456_290_861 });
    expect(await make([fx('rpc-getblockheight')]).helius.call('getBlockHeight', [])).toBe(456_290_712);
    const statuses = await make([fx('rpc-getsignaturestatuses')]).helius.call('getSignatureStatuses', [[SIGNATURE]]);
    expect(statuses.value[0]).toMatchObject({ slot: 477_252_408, confirmationStatus: 'finalized', err: null });
    const accounts = await make([fx('rpc-getmultipleaccounts')]).helius.call('getMultipleAccounts', [[TIDY]]);
    expect(accounts.value[0]).toMatchObject({ lamports: 23_760_001n, owner: '11111111111111111111111111111111', executable: false });
    expect((await make([fx('rpc-getpriorityfeeestimate')]).helius.call('getPriorityFeeEstimate', [{}])).priorityFeeEstimate).toBe(10_000);
  });

  it('sendTransaction returns the signature (test-input: the recorded signature stands in, nothing is ever sent in tests)', async () => {
    const { helius } = make([{ status: 200, body: { jsonrpc: '2.0', id: 1, result: SIGNATURE } }]);
    expect(await helius.call('sendTransaction', ['signedBase64', { skipPreflight: false }])).toBe(SIGNATURE);
  });
});

describe('Helius client: hostile and refused', () => {
  it.each([
    ['not JSON', { status: 200, bodyText: '{"result":' } as Step],
    ['no accounts', withBody('accounts-v2-tidy-spl', (b) => delete (b.result.value as Partial<PageBody['result']['value']>).accounts)],
    ['accounts that is not a list', withBody('accounts-v2-tidy-spl', (b) => ((b.result.value as { accounts: unknown }).accounts = {}))],
    ['data that is not base64', withBody('accounts-v2-tidy-spl', (b) => (b.result.value.accounts[0]!.account['data'] = ['***', 'base64']))],
    ['data in another encoding', withBody('accounts-v2-tidy-spl', (b) => (b.result.value.accounts[0]!.account['data'] = ['AAAA', 'base58']))],
    ['a pubkey that is not an address', withBody('accounts-v2-tidy-spl', (b) => (b.result.value.accounts[0]!.pubkey = 'nope'))],
    ['an owner program that is not an address', withBody('accounts-v2-tidy-spl', (b) => (b.result.value.accounts[0]!.account['owner'] = 5))],
    ['a negative lamports', withBody('accounts-v2-tidy-spl', (b) => (b.result.value.accounts[0]!.account['lamports'] = -1))],
    ['a fractional lamports', withBody('accounts-v2-tidy-spl', (b) => (b.result.value.accounts[0]!.account['lamports'] = 1.5))],
    ['lamports above 2^64 - 1', { status: 200, bodyText: JSON.stringify({ jsonrpc: '2.0', id: 1, result: { context: { slot: 1 }, value: { accounts: [], paginationKey: null } } }).replace('"accounts":[]', '"accounts":[{"pubkey":"' + TIDY + '","account":{"lamports":18446744073709551616,"owner":"' + TOKEN + '","data":["","base64"],"executable":false}}]') }],
    ['a cursor that is a number', withBody('accounts-v2-tidy-spl', (b) => (b.result.value.paginationKey = 7))],
  ])('%s is malformed_response and is not retried', async (_name, step) => {
    const { t, helius } = make([step]);
    await expect(page(helius)).rejects.toMatchObject({ code: 'malformed_response' });
    expect(t.calls).toHaveLength(1);
  });

  it('only the allowlisted methods can be called; the V1 token-account read is no longer callable, and nothing is sent', async () => {
    const { t, helius } = make([fx('accounts-v2-tidy-spl')]);
    await expect(helius.call('getProgramAccounts' as never, [])).rejects.toMatchObject({ code: 'method_not_allowed' });
    await expect(helius.call('getTokenAccountsByOwner' as never, [TIDY, { programId: TOKEN }])).rejects.toMatchObject({ code: 'method_not_allowed' });
    expect(t.calls).toHaveLength(0);
  });

  const balance = (text: string): Step => ({ status: 200, bodyText: `{"jsonrpc":"2.0","id":1,"result":{"context":{"slot":1},"value":${text}}}` });
  it('lamports are exact to 2^64 - 1: an integer above 2^53 is read from its text, not rounded (GAP-13)', async () => {
    for (const text of ['0', '9007199254740991', '9007199254740992', '9007199254740993', '18446744073709551615']) {
      expect((await make([balance(text)]).helius.call('getBalance', [TIDY])).value, text).toBe(BigInt(text));
    }
    await expect(make([balance('18446744073709551616')]).helius.call('getBalance', [TIDY])).rejects.toMatchObject({ code: 'malformed_response' });
  });

  it('on a runtime without source access an unsafe number is unknown (null), never a rounded value; safe numbers stay exact', async () => {
    const make2 = (step: Step) => {
      const t = testIo([step]);
      return createHeliusClient({ apiKey: KEY, io: t.io, exactNumbers: false });
    };
    expect((await make2(balance('9007199254740993')).call('getBalance', [TIDY])).value).toBeNull();
    expect((await make2(balance('18446744073709551615')).call('getBalance', [TIDY])).value).toBeNull();
    expect((await make2(balance('9007199254740991')).call('getBalance', [TIDY])).value).toBe(9_007_199_254_740_991n);
    expect((await make2(fx('rpc-getbalance')).call('getBalance', [TIDY])).value).toBe(23_760_001n);
  });

  it('a JSON-RPC error object becomes rpc_error with its code, and HTTP 401 and 403 are typed', async () => {
    await expect(make([{ status: 200, body: { jsonrpc: '2.0', id: 1, error: { code: -32602, message: 'Invalid params: contains api-key' } } }]).helius.call('getBlockHeight', [])).rejects.toMatchObject({ code: 'rpc_error', rpcCode: -32602 });
    await expect(make([{ status: 401, body: {} }]).helius.call('getBlockHeight', [])).rejects.toMatchObject({ code: 'unauthorized' });
    await expect(make([{ status: 403, body: {} }]).helius.call('getBlockHeight', [])).rejects.toMatchObject({ code: 'forbidden' });
  });
});

describe('Helius client: retries and pacing', () => {
  const ok: Step = { status: 200, body: { jsonrpc: '2.0', id: 1, result: 477252408 } };

  it('backs off on 429 and 5xx: one second, doubling, inside the deadline; stops when the next wait would pass it', async () => {
    const { t, helius } = make([{ status: 429, body: {} }, { status: 503, body: {} }, ok]);
    expect(await helius.call('getBlockHeight', [])).toBe(477252408);
    expect(t.sleeps).toEqual([1_000, 2_000]);
    const down = make([{ status: 429, body: {} }]);
    await expect(down.helius.call('getBlockHeight', [])).rejects.toMatchObject({ code: 'rate_limited' });
    expect(down.t.sleeps).toEqual([1_000, 2_000, 4_000]); // the next wait (8 s) would pass the 8 s deadline
    expect(down.helius.attempts()).toBe(4);
  });

  it('sendTransaction retries a 429 but never a timeout (a send that timed out may have landed)', async () => {
    const sig: Step = { status: 200, body: { jsonrpc: '2.0', id: 1, result: SIGNATURE } };
    const rate = make([{ status: 429, body: {} }, sig]);
    expect(await rate.helius.call('sendTransaction', ['tx'])).toBe(SIGNATURE);
    const lost = make([timeoutError()]);
    await expect(lost.helius.call('sendTransaction', ['tx'])).rejects.toMatchObject({ code: 'timeout' });
    expect(lost.t.calls).toHaveLength(1);
    const read = make([timeoutError(), ok]);
    expect(await read.helius.call('getBlockHeight', [])).toBe(477252408);
  });

  it('keeps one instance under its limits: sends go one a second, reads ten a second', async () => {
    const sig: Step = { status: 200, body: { jsonrpc: '2.0', id: 1, result: SIGNATURE } };
    const { t, helius } = make([sig]);
    await helius.call('sendTransaction', ['a']);
    await helius.call('sendTransaction', ['b']);
    expect(t.sleeps).toEqual([1_000]);
    const reads = make([ok]);
    for (let i = 0; i < 12; i += 1) await reads.helius.call('getBlockHeight', []);
    expect(reads.t.sleeps.length).toBe(2); // ten at once, then paced
  });
});

describe('Helius client: the key and the URL never leave', () => {
  const leaky = new Error(`request to ${UPSTREAM.helius.origin}/?api-key=${KEY} failed: ${KEY}`);

  it('a fetch error that contains the URL becomes a fixed-word error: not in the message, not in the fields, not in the logs', async () => {
    const { t, helius } = make([leaky]);
    const error = await helius.call('getBlockHeight', []).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(error).toMatchObject({ code: 'network' });
    const everything = JSON.stringify({ message: (error as Error).message, own: Object.getOwnPropertyNames(error), stack: (error as Error).stack?.split('\n')[0], logs: t.logs, cause: (error as { cause?: unknown }).cause });
    expect(everything).not.toContain(KEY);
    expect(everything).not.toContain('api-key');
    expect(everything).not.toContain('helius-rpc.com');
    expect((error as { cause?: unknown }).cause).toBeUndefined();
  });

  it('an answer that echoes the URL is never copied into an error or a log', async () => {
    const echo: Step = { status: 500, bodyText: `upstream failure at ${UPSTREAM.helius.origin}/?api-key=${KEY}` };
    const { t, helius } = make([echo]);
    const error = await helius.call('getBlockHeight', []).then(() => undefined, (e: unknown) => e);
    expect(JSON.stringify([(error as Error).message, t.logs])).not.toContain(KEY);
  });

  it('scrub removes secret values, api-key pairs and URLs from any text', () => {
    const text = `boom https://mainnet.helius-rpc.com/?api-key=${KEY}&x=1 and ${KEY} and api-key=abc123`;
    const out = scrub(text, [KEY]);
    expect(out).not.toContain(KEY);
    expect(out).not.toContain('helius-rpc');
    expect(out).not.toContain('abc123');
  });
});
