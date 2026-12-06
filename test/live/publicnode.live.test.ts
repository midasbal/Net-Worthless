// The one live check on the independent RPC (Gap 10, decided: PublicNode, keyless, browser-direct). At most 6 requests,
// all sent with a browser Origin: a preflight, a getMultipleAccounts of the lookup tables of the recorded sale, and up to
// four simulateTransaction calls of the recorded final transaction that find out how many post-state accounts
// simulateTransaction returns (getMultipleAccounts is capped at 10). The answer goes to the git-ignored notes file.
//   node ./node_modules/vitest/vitest.mjs run --config vitest.live.config.mts test/live/publicnode.live.test.ts
import { appendFileSync } from 'node:fs';

import { expect, it } from 'vitest';

import { INDEPENDENT_RPC_ORIGIN } from '@core/constants';

import { spend } from '../../scripts/lib/fixture-io.mjs';
import { loadFixture } from '../support/fixtures';

const BROWSER_ORIGIN = 'https://networthless.example';
const NOTES = new URL('../../.raw-capture/publicnode-notes.txt', import.meta.url);
const note = (line: string) => appendFileSync(NOTES, `${line}\n`);

async function send(init: RequestInit): Promise<{ status: number; headers: Headers; json: unknown }> {
  spend('provider:r06c');
  const res = await fetch(INDEPENDENT_RPC_ORIGIN, { ...init, signal: AbortSignal.timeout(60_000) });
  const text = await res.text();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: res.status, headers: res.headers, json };
}
const post = (body: unknown) => send({ method: 'POST', headers: { 'content-type': 'application/json', origin: BROWSER_ORIGIN }, body: JSON.stringify(body) });

it('answers a browser-origin preflight, getMultipleAccounts and simulateTransaction, and tells how many post-state accounts a simulation returns', async () => {
  const preflight = await send({ method: 'OPTIONS', headers: { origin: BROWSER_ORIGIN, 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' } });
  note(`preflight: HTTP ${preflight.status}, allow-origin=${preflight.headers.get('access-control-allow-origin')}`);
  expect(preflight.status).toBeLessThan(300);
  expect(preflight.headers.get('access-control-allow-origin')).not.toBeNull();

  const tablesRequest = loadFixture('solana-rpc', 'lookup-tables-xorca-sale').provenance.requestBody as { params: [string[]] };
  const tables = await post(tablesRequest);
  const found = (tables.json as { result?: { value?: unknown[] } }).result?.value?.length;
  note(`getMultipleAccounts (${tablesRequest.params[0].length} lookup tables): HTTP ${tables.status}, returned ${found}, allow-origin=${tables.headers.get('access-control-allow-origin')}`);
  expect(tables.status).toBe(200);
  expect(found).toBe(tablesRequest.params[0].length);

  const recorded = loadFixture('solana-rpc', 'simulate-xorca-sale').provenance.requestBody as { params: [string, Record<string, unknown>] };
  const writable = [1, 2, 3].flatMap((n) => (loadFixture('solana-rpc', `pre-state-xorca-sale-${n}`).provenance.requestBody as { params: [string[]] }).params[0]);
  const simulate = async (count: number) => {
    const res = await post({ jsonrpc: '2.0', id: 1, method: 'simulateTransaction', params: [recorded.params[0], { ...recorded.params[1], accounts: { addresses: writable.slice(0, count), encoding: 'base64' } }] });
    const value = (res.json as { result?: { value?: { err: unknown; accounts?: unknown[] } } }).result?.value;
    note(`simulateTransaction with ${count} post-state accounts: HTTP ${res.status}, err=${JSON.stringify(value?.err)}, accounts returned=${value?.accounts?.length ?? 'none'}${value ? '' : ` body=${JSON.stringify(res.json).slice(0, 140)}`}`);
    return res.status === 200 && value !== undefined && value.err === null && value.accounts?.length === count;
  };

  // 25 first (all writable accounts of the recorded sale); only if refused, narrow down around the getMultipleAccounts cap.
  let cap: string;
  if (await simulate(writable.length)) cap = `no cap up to ${writable.length} accounts`;
  else if (!(await simulate(10))) cap = 'fewer than 10 accounts (unexpected)';
  else cap = (await simulate(11)) ? 'between 11 and 24 accounts (not narrowed further within the request budget)' : 'capped at 10 accounts';
  note(`RESULT: simulateTransaction post-state list: ${cap}`);
  expect(cap).not.toContain('unexpected');
});
