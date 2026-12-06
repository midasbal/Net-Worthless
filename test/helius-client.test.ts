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

describe('Helius client: the recorded answers', () => {
  it('parses the recorded token-account reads (SPL and Token-2022, tidy and spam-heavy) and sends one POST JSON-RPC with the key only in the URL', async () => {
    const { t, helius } = make([fx('accounts-tidy-spl')]);
    const accounts = await helius.tokenAccountsByOwner(TIDY, TOKEN);
    expect(accounts.value).toHaveLength(14);
    expect(accounts.value[0]?.account.data.parsed.info.mint).toBeTypeOf('string');
    const call = t.calls[0];
    expect(call?.method).toBe('POST');
    expect(call?.url).toBe(`${UPSTREAM.helius.origin}/?api-key=${KEY}`);
    expect(JSON.parse(call?.body ?? '{}')).toMatchObject({ jsonrpc: '2.0', method: 'getTokenAccountsByOwner', params: [TIDY, { programId: TOKEN }, { encoding: 'jsonParsed', commitment: 'confirmed' }] });
    expect(call?.body).not.toContain(KEY);
    for (const [name, count] of [['accounts-spam-heavy-spl', 386], ['accounts-spam-heavy-token2022', 37], ['accounts-tidy-token2022', 5]] as const) {
      expect((await make([fx(name)]).helius.tokenAccountsByOwner(TIDY, TOKEN)).value, name).toHaveLength(count);
    }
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
    expect((await make([fx('rpc-getbalance')]).helius.call('getBalance', [TIDY])).value).toBe(23_760_001);
    expect((await make([fx('rpc-getlatestblockhash')]).helius.call('getLatestBlockhash', [])).value).toMatchObject({ lastValidBlockHeight: 456_290_861 });
    expect(await make([fx('rpc-getblockheight')]).helius.call('getBlockHeight', [])).toBe(456_290_712);
    const statuses = await make([fx('rpc-getsignaturestatuses')]).helius.call('getSignatureStatuses', [[SIGNATURE]]);
    expect(statuses.value[0]).toMatchObject({ slot: 477_252_408, confirmationStatus: 'finalized', err: null });
    const accounts = await make([fx('rpc-getmultipleaccounts')]).helius.call('getMultipleAccounts', [[TIDY]]);
    expect(accounts.value[0]).toMatchObject({ lamports: 23_760_001, owner: '11111111111111111111111111111111', executable: false });
    expect((await make([fx('rpc-getpriorityfeeestimate')]).helius.call('getPriorityFeeEstimate', [{}])).priorityFeeEstimate).toBe(10_000);
  });

  it('sendTransaction returns the signature (test-input: the recorded signature stands in, nothing is ever sent in tests)', async () => {
    const { helius } = make([{ status: 200, body: { jsonrpc: '2.0', id: 1, result: SIGNATURE } }]);
    expect(await helius.call('sendTransaction', ['signedBase64', { skipPreflight: false }])).toBe(SIGNATURE);
  });
});

describe('Helius client: hostile and refused', () => {
  it.each(['hostile-accounts-malformed-json', 'hostile-accounts-missing-fields', 'hostile-accounts-wrong-types', 'hostile-accounts-huge-numbers'])('%s is malformed_response and is not retried', async (name) => {
    const { t, helius } = make([fx(name)]);
    await expect(helius.tokenAccountsByOwner(TIDY, TOKEN)).rejects.toMatchObject({ code: 'malformed_response' });
    expect(t.calls).toHaveLength(1);
  });

  it('only the allowlisted methods can be called, and an invalid owner is refused before anything is sent', async () => {
    const { t, helius } = make([fx('accounts-tidy-spl')]);
    await expect(helius.call('getProgramAccounts' as never, [])).rejects.toMatchObject({ code: 'method_not_allowed' });
    await expect(helius.tokenAccountsByOwner('not-an-address', TOKEN)).rejects.toMatchObject({ code: 'validation' });
    expect(t.calls).toHaveLength(0);
  });

  it('getTokenAccountsByOwnerV2 is refused with a typed error until R1.1 defines its schema, and nothing is sent', async () => {
    const { t, helius } = make([fx('accounts-tidy-spl')]);
    await expect(helius.call('getTokenAccountsByOwnerV2' as never, [TIDY])).rejects.toMatchObject({ code: 'method_not_allowed' });
    expect(t.calls).toHaveLength(0);
  });

  it('a token amount is a u64 or the whole answer is refused: above 2^64 - 1 (still 20 digits) or with a leading zero', async () => {
    for (const bad of ['18446744073709551616', '99999999999999999999', '0005', '']) {
      const body = structuredClone(fx('accounts-tidy-spl').response.body) as { result: { value: { account: { data: { parsed: { info: { tokenAmount: { amount: string } } } } } }[] } };
      const first = body.result.value[0];
      if (!first) throw new Error('fixture shape');
      first.account.data.parsed.info.tokenAmount.amount = bad;
      await expect(make([{ status: 200, body }]).helius.tokenAccountsByOwner(TIDY, TOKEN), JSON.stringify(bad)).rejects.toMatchObject({ code: 'malformed_response' });
    }
    const max = structuredClone(fx('accounts-tidy-spl').response.body) as { result: { value: { account: { data: { parsed: { info: { tokenAmount: { amount: string } } } } } }[] } };
    const first = max.result.value[0];
    if (!first) throw new Error('fixture shape');
    first.account.data.parsed.info.tokenAmount.amount = '18446744073709551615';
    expect((await make([{ status: 200, body: max }]).helius.tokenAccountsByOwner(TIDY, TOKEN)).value[0]?.account.data.parsed.info.tokenAmount.amount).toBe('18446744073709551615');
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
