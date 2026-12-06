import { describe, expect, it } from 'vitest';

import { createPublicNodeClient } from '@client/publicnode';
import { checkSaleTwice, SALE_BLOCKED_MESSAGE } from '@client/sale-check';
import { INDEPENDENT_RPC_ORIGIN } from '@core/constants';
import { UpstreamError } from '@core/upstream-error';

import { loadFixture } from './support/fixtures';
import { fixtureStep, testIo, timeoutError, type Step } from './support/upstream';

const fx = (name: string) => fixtureStep('solana-rpc', name);
const make = (steps: Parameters<typeof testIo>[0]) => {
  const t = testIo(steps);
  return { t, node: createPublicNodeClient({ io: t.io }) };
};
const requestOf = (name: string) => loadFixture('solana-rpc', name).provenance.requestBody as { params: unknown[] };
const WRITABLE = [1, 2, 3].flatMap((n) => (requestOf(`pre-state-xorca-sale-${n}`).params[0] as string[]));

describe('PublicNode client: the recorded answers', () => {
  it('reads 25 accounts in chunks of 10, in order, one request at a time: the requests are the recorded ones', async () => {
    const { t, node } = make([fx('pre-state-xorca-sale-1'), fx('pre-state-xorca-sale-2'), fx('pre-state-xorca-sale-3')]);
    const accounts = await node.getMultipleAccounts(WRITABLE);
    expect(accounts).toHaveLength(25);
    expect(t.calls).toHaveLength(3);
    expect(t.calls.map((c) => (JSON.parse(c.body ?? '{}') as { params: [string[]] }).params[0].length)).toEqual([10, 10, 5]);
    for (const [i, call] of t.calls.entries()) expect(JSON.parse(call.body ?? '{}')).toMatchObject({ method: 'getMultipleAccounts', params: requestOf(`pre-state-xorca-sale-${i + 1}`).params });
    expect(t.calls.every((c) => c.url === INDEPENDENT_RPC_ORIGIN && c.method === 'POST')).toBe(true);
    expect(Object.keys(t.calls[0]?.headers ?? {}).sort()).toEqual(['content-type']);
    const wallet = accounts[0];
    expect(wallet?.owner).toBe('11111111111111111111111111111111');
    expect(typeof wallet?.lamports).toBe('bigint');
    expect(accounts.filter((a) => a === null).length).toBeGreaterThanOrEqual(1); // the temporary account does not exist yet
  });

  it('simulates with the post-state of the accounts asked for, in the order asked', async () => {
    const recorded = requestOf('simulate-xorca-sale') as { params: [string, { accounts: { addresses: string[] } }] };
    const { t, node } = make([fx('simulate-xorca-sale')]);
    const outcome = await node.simulateTransaction(recorded.params[0], recorded.params[1].accounts.addresses);
    expect(outcome.err).toBeNull();
    expect(outcome.unitsConsumed).toBeGreaterThan(0);
    expect(outcome.accounts).toHaveLength(recorded.params[1].accounts.addresses.length);
    expect(JSON.parse(t.calls[0]?.body ?? '{}')).toMatchObject({ method: 'simulateTransaction', params: [recorded.params[0], { sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed', accounts: { addresses: recorded.params[1].accounts.addresses } }] });
  });

  it('a request the provider refuses (more than 10 accounts) is rpc_error with the JSON-RPC code', async () => {
    const { node } = make([fx('getmultipleaccounts-over-10-accounts-refused')]);
    await expect(node.getMultipleAccounts(WRITABLE.slice(0, 10))).rejects.toMatchObject({ code: 'rpc_error', rpcCode: -32602, status: 403 });
  });
});

describe('PublicNode client: hostile answers and failures', () => {
  it('rejects a malformed body, lamports above 2^53, a post-state list of the wrong length, and an answer of the wrong length', async () => {
    await expect(make([fx('hostile-simulate-malformed-json')]).node.simulateTransaction('AAAA')).rejects.toMatchObject({ code: 'malformed_response' });
    await expect(make([fx('hostile-simulate-huge-and-missing')]).node.simulateTransaction('AAAA', [WRITABLE[0] ?? ''])).rejects.toMatchObject({ code: 'malformed_response' });
    await expect(make([fx('pre-state-xorca-sale-1')]).node.getMultipleAccounts(WRITABLE.slice(0, 9))).rejects.toMatchObject({ code: 'malformed_response' });
  });

  it('types 429, 403, 5xx, timeouts and connection failures, and never retries inside the client', async () => {
    for (const [step, code] of [[{ status: 429, body: {} }, 'rate_limited'], [{ status: 403, body: {} }, 'forbidden'], [{ status: 503, body: {} }, 'unavailable'], [timeoutError(), 'timeout'], [new TypeError('fetch failed'), 'network']] as [Step, string][]) {
      const { t, node } = make([step]);
      await expect(node.getMultipleAccounts(WRITABLE.slice(0, 2)), code).rejects.toMatchObject({ code });
      expect(t.calls).toHaveLength(1);
    }
  });

  it('refuses invalid addresses and transaction text before sending', async () => {
    const { t, node } = make([fx('pre-state-xorca-sale-1')]);
    await expect(node.getMultipleAccounts(['nope'])).rejects.toMatchObject({ code: 'validation' });
    await expect(node.simulateTransaction('not base64!')).rejects.toMatchObject({ code: 'validation' });
    expect(t.calls).toHaveLength(0);
  });
});

describe('"fails twice, the sale is blocked" (SPEC 4.6)', () => {
  const ok = { ok: true } as const;
  const violation = { ok: false, violations: [{ code: 'route_minimum_below_agreed', message: 'm' }] } as const;

  it('verifies on the first attempt without a second', async () => {
    let attempts = 0;
    expect(await checkSaleTwice(() => (attempts += 1, Promise.resolve(ok)))).toEqual({ kind: 'verified' });
    expect(attempts).toBe(1);
  });

  it('a failed first attempt (a verification mismatch or an error) is followed by exactly one more, which can verify', async () => {
    for (const first of [() => Promise.resolve(violation), () => Promise.reject(new UpstreamError('publicnode', 'timeout'))]) {
      let attempts = 0;
      const result = await checkSaleTwice(() => (attempts += 1, attempts === 1 ? first() : Promise.resolve(ok)));
      expect(result).toEqual({ kind: 'verified' });
      expect(attempts).toBe(2);
    }
  });

  it('two failures block the sale with the plain message and the reasons, and there is no third attempt and no weaker fallback', async () => {
    let attempts = 0;
    const result = await checkSaleTwice(() => (attempts += 1, attempts === 1 ? Promise.resolve(violation) : Promise.reject(new UpstreamError('publicnode', 'rate_limited'))));
    expect(attempts).toBe(2);
    expect(result).toEqual({ kind: 'blocked', message: SALE_BLOCKED_MESSAGE, attempts: [{ reason: 'violation', codes: ['route_minimum_below_agreed'] }, { reason: 'error', codes: ['rate_limited'] }] });
    expect(SALE_BLOCKED_MESSAGE).toBe("Couldn't verify this sale right now. Please try again later.");
  });
});
