// R0.6 live run (single, cheap; never part of CI). Budgets for this run: Helius 30, public RPC 15, Jupiter 6.
//   node --env-file=/root/long-tail/.env ./node_modules/vitest/vitest.mjs run --config vitest.live.config.mts test/live/r06.live.test.ts
// Nothing is sent: every transaction is built, decoded and simulated only.
import { appendFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { INDEPENDENT_RPC_ORIGIN } from '@core/constants';
import {
  assembleV0,
  checkSwapDelta,
  clientTerms,
  closedAccountsOf,
  feeLamportsOf,
  jupiterBuildQuery,
  minimumReceivedFor,
  type SaleTerms,
  writableAccountsOf,
  decodeTransaction,
  fromBase64,
  lookupTablesFromAccounts,
  partsFromJupiterBuild,
  setComputeUnitLimit,
  type ChainLookupTables,
  type InstructionSpec,
  verifyTransaction,
} from '@core/solana';

import { capture, helius, jupiterBuild, jupiterQuote, providerRpc, publicRpc, publicRpcPreflight, responseBlock, type HttpResult } from './support';
import { loadFixture } from '../support/fixtures';
import { BLOCKHASH, paritySelection, recordedAccounts, rpcStates, type RpcAccount, USER } from '../support/solana';

const BROWSER_ORIGIN = 'https://app.example';
const SCRIPT = 'test/live/r06.live.test.ts';
const XORCA = 'xorcaYqbXUNz3474ubUMJAdu2xgPsew3rUCe5ughT3N';
const WSOL = 'So11111111111111111111111111111111111111112';
// Console output of a passing test is not shown, so notes go to the git-ignored raw buffer as they happen.
/** A response captured earlier, shaped like a live one. */
function recorded(upstream: 'jupiter', name: string): HttpResult {
  const { response } = loadFixture(upstream, name);
  return { status: response.status, headers: response.headers, text: JSON.stringify(response.body), json: response.body };
}

const NOTES_FILE = new URL('../../.raw-capture/r06-notes.txt', import.meta.url);
const note = (line: string) => appendFileSync(NOTES_FILE, `${line}\n`);
// R06_PARTS (comma list of parity, cors, burst, origin, sale) limits a re-run so that no request budget is spent twice.
const PARTS = (process.env['R06_PARTS'] ?? 'parity,cors,burst,origin,sale').split(',');
const part = (name: string) => PARTS.includes(name);

interface SimValue {
  err: unknown;
  unitsConsumed?: number;
  accounts?: (RpcAccount | null)[];
}
const simValue = (r: HttpResult): SimValue => (r.json as { result: { value: SimValue } }).result.value;
const errText = (v: SimValue): string => JSON.stringify(v.err);

function assembleClose(instructions: readonly InstructionSpec[]) {
  return assembleV0({ feePayer: USER, blockhash: BLOCKHASH, lastValidBlockHeight: 1n, instructions });
}

async function simulateHelius(instructions: readonly InstructionSpec[], name: string, expectation: string) {
  const assembled = assembleClose(instructions);
  const body = { jsonrpc: '2.0', id: 1, method: 'simulateTransaction', params: [assembled.base64, { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed' }] };
  const result = await helius(body);
  capture('helius', name, {
    origin: 'https://mainnet.helius-rpc.com', method: 'POST', path: '/', requestBody: body, script: SCRIPT, note: expectation,
    response: responseBlock(result.status, result.headers, result.text),
  });
  return simValue(result);
}

describe.skipIf(!part('parity'))('R0.6 parity gate (Helius simulation of transactions rebuilt with Kit)', () => {
  const selection = Object.fromEntries(paritySelection().map((s) => [s.name, s.instructions]));
  const run = (name: string, expectation: string) => simulateHelius(selection[name] ?? [], name, expectation);

  it('27 closes of empty SPL accounts consume 3,240 compute units', async () => {
    const value = await run('parity-27-closes', 'parity gate: 27 closes of empty SPL accounts, no compute-budget instructions (expected 3,240 compute units)');
    note(`27 closes: err=${errText(value)} units=${value.unitsConsumed}`);
    expect(value.err).toBeNull();
    expect(value.unitsConsumed).toBe(3240);
  });

  it('12 burn+close pairs consume 3,096 compute units', async () => {
    const value = await run('parity-12-burn-close-pairs', 'parity gate: 12 burn+close pairs, no compute-budget instructions (expected 3,096 compute units)');
    note(`12 pairs: err=${errText(value)} units=${value.unitsConsumed}`);
    expect(value.err).toBeNull();
    expect(value.unitsConsumed).toBe(3096);
  });

  it('closing a Token-2022 account with a withheld fee fails with custom error 35', async () => {
    const value = await run('parity-withheld-fee-close', 'parity gate: close of a Token-2022 account with a withheld transfer fee (expected custom error 35)');
    note(`withheld-fee close: err=${errText(value)}`);
    expect(errText(value)).toMatch(/"Custom":35\}/);
  });

  it('burn+close of a frozen account with a balance fails with custom error 17', async () => {
    const value = await run('parity-frozen-burn-close', 'parity gate: burn+close of a frozen account with a balance (expected custom error 17)');
    note(`frozen burn+close: err=${errText(value)}`);
    expect(errText(value)).toMatch(/"Custom":17\}/);
  });
});

describe('R0.6 independent RPC (Solana public mainnet)', () => {
  it.skipIf(!part('cors'))('answers a browser preflight with CORS headers', async () => {
    const preflight = await publicRpcPreflight(INDEPENDENT_RPC_ORIGIN, BROWSER_ORIGIN);
    capture('solana-rpc', 'cors-preflight', {
      origin: INDEPENDENT_RPC_ORIGIN, method: 'OPTIONS', path: '/', script: SCRIPT, note: `browser preflight sent with Origin ${BROWSER_ORIGIN}, Access-Control-Request-Method POST, Access-Control-Request-Headers content-type`,
      response: responseBlock(preflight.status, preflight.headers, preflight.text),
    });
    note(`preflight: HTTP ${preflight.status}, allow-origin=${preflight.headers['access-control-allow-origin']}, allow-headers=${preflight.headers['access-control-allow-headers']}, allow-methods=${preflight.headers['access-control-allow-methods']}`);
    expect(preflight.status).toBeLessThan(300);
    expect(['*', BROWSER_ORIGIN]).toContain(preflight.headers['access-control-allow-origin']);
  });

  it.skipIf(!part('burst'))('shows its rate-limit behaviour on a short burst', async () => {
    const calls = await Promise.all(Array.from({ length: 6 }, (_, i) => publicRpc(INDEPENDENT_RPC_ORIGIN, { jsonrpc: '2.0', id: i, method: 'getVersion' }, BROWSER_ORIGIN)));
    const statuses = calls.map((c) => c.status);
    const limitHeaders = Object.keys(calls[0]?.headers ?? {}).filter((h) => /ratelimit|retry/.test(h));
    note(`burst of 6 parallel getVersion: statuses=${statuses.join(',')}; rate-limit headers=${limitHeaders.join(',') || 'none'}; allow-origin=${calls[0]?.headers['access-control-allow-origin']}`);
    expect(statuses.every((s) => s === 200 || s === 429)).toBe(true);
  });

  it.skipIf(!part('origin'))('answers a POST that carries a browser Origin', async () => {
    const result = await publicRpc(INDEPENDENT_RPC_ORIGIN, { jsonrpc: '2.0', id: 1, method: 'getVersion' }, 'http://localhost:3000');
    note(`POST getVersion with Origin http://localhost:3000: HTTP ${result.status}, allow-origin=${result.headers['access-control-allow-origin']}, body=${result.text.slice(0, 120)}`);
    expect(result.status).toBe(200);
  });
});

describe.skipIf(!part('sale'))('R0.6 a fresh Jupiter sale, verified through the independent provider (PublicNode, sent with a browser Origin)', () => {
  const PROVIDER = 'https://solana-rpc.publicnode.com';
  const BROWSER = 'https://networthless.example';
  const rpc = (id: number, method: string, params: unknown[]) => ({ jsonrpc: '2.0', id, method, params });

  it('quotes and builds, resolves lookup tables from the chain, reads every writable account, simulates, and passes the policy and the delta check', async () => {
    // 1. The client's own quote (keyless, browser-direct) fixes the minimum it agrees to. Nothing from the build response is trusted for terms.
    // R06_REUSE_JUPITER re-uses the quote and the build already captured by an earlier run of this test (no Jupiter request).
    const reuse = process.env['R06_REUSE_JUPITER'] === '1';
    const quoteQuery = { inputMint: XORCA, outputMint: WSOL, amount: '528906' };
    const quote = reuse ? recorded('jupiter', 'order-quote-only-xorca') : await jupiterQuote(quoteQuery);
    if (!reuse) {
      capture('jupiter', 'order-quote-only-xorca', {
        origin: 'https://api.jup.ag', method: 'GET', path: '/swap/v2/order', query: quoteQuery, script: SCRIPT, note: 'the client\'s own keyless quote (no taker) for the sale that is built next; fixes the minimum received the client agrees to',
        response: responseBlock(quote.status, quote.headers, quote.text),
      });
    }
    expect(quote.status).toBe(200);
    const quotedOut = BigInt((quote.json as { outAmount: string }).outAmount);
    const minimumReceived = minimumReceivedFor(quotedOut, 100n);

    // 2. The build. The request carries only the typed parameters (no tip, no fee account).
    const query = jupiterBuildQuery({ inputMint: XORCA, outputMint: WSOL, amount: 528_906n, taker: USER, slippageBps: 100 });
    const build = reuse ? recorded('jupiter', 'build-xorca-sale-fresh') : await jupiterBuild(query);
    if (!reuse) {
      capture('jupiter', 'build-xorca-sale-fresh', {
        origin: 'https://api.jup.ag', method: 'GET', path: '/swap/v2/build', query, script: SCRIPT, note: 'a fresh build for about $1 of xORCA to SOL by a real public holder, taken during the R0.6 review run; never signed or sent',
        response: responseBlock(build.status, build.headers, build.text),
      });
    }
    expect(build.status).toBe(200);
    const body = build.json as { addressesByLookupTableAddress: Record<string, string[]> };
    const parts = partsFromJupiterBuild(body);
    const inputAccount = recordedAccounts('accounts-spam-heavy-spl').find((a) => a.mint === XORCA)?.pubkey ?? '';

    // 3. Lookup tables from the chain, through the provider, with a browser Origin. Only the table addresses come from Jupiter.
    const tableAddresses = Object.keys(body.addressesByLookupTableAddress);
    const tablesBody = rpc(1, 'getMultipleAccounts', [tableAddresses, { encoding: 'base64', commitment: 'confirmed' }]);
    const tablesResponse = await providerRpc(PROVIDER, tablesBody, BROWSER);
    capture('solana-rpc', 'lookup-tables-xorca-sale', {
      origin: PROVIDER, method: 'POST', path: '/', requestBody: tablesBody, script: SCRIPT,
      note: `the address lookup tables of the fresh build, read from the chain through PublicNode with the browser Origin ${BROWSER}`,
      response: responseBlock(tablesResponse.status, tablesResponse.headers, tablesResponse.text),
    });
    note(`PublicNode getMultipleAccounts (tables): HTTP ${tablesResponse.status}, allow-origin=${tablesResponse.headers['access-control-allow-origin']}`);
    expect(tablesResponse.status).toBe(200);
    const values = (tablesResponse.json as { result: { value: ({ owner: string; data: [string, string] } | null)[] } }).result.value;
    const tables: ChainLookupTables = lookupTablesFromAccounts(tableAddresses.map((address, i) => ({ address, owner: values[i]?.owner ?? '', data: fromBase64(values[i]?.data[0] ?? '') })));
    note(`lookup tables: ${tableAddresses.length} referenced; the chain's lists equal Jupiter's for ${tableAddresses.filter((t) => JSON.stringify(tables[t]) === JSON.stringify(body.addressesByLookupTableAddress[t])).length}`);

    // 4. Assemble with chain tables, decode, and read EVERY writable account (pre-state).
    const first = assembleV0({ feePayer: USER, blockhash: parts.blockhash, lastValidBlockHeight: parts.lastValidBlockHeight, instructions: parts.instructions, lookupTables: tables });
    const writable = writableAccountsOf(decodeTransaction(first.bytes, tables));
    note(`writable accounts to read: ${writable.length}`);
    expect(writable.length).toBeLessThanOrEqual(100);
    // The provider caps getMultipleAccounts at 10 accounts per call, so the pre-state is read in chunks.
    const preValues: (RpcAccount | null)[] = [];
    for (let from = 0, chunk = 1; from < writable.length; from += 10, chunk += 1) {
      const addresses = writable.slice(from, from + 10);
      const preBody = rpc(1, 'getMultipleAccounts', [addresses, { encoding: 'base64', commitment: 'confirmed' }]);
      const pre = await providerRpc(PROVIDER, preBody, BROWSER);
      capture('solana-rpc', `pre-state-xorca-sale-${chunk}`, {
        origin: PROVIDER, method: 'POST', path: '/', requestBody: preBody, script: SCRIPT, note: `the pre-state of writable accounts ${from + 1} to ${from + addresses.length} of the fresh sale, read through PublicNode (10 accounts at most per call)`,
        response: responseBlock(pre.status, pre.headers, pre.text),
      });
      expect(pre.status).toBe(200);
      preValues.push(...(pre.json as { result: { value: (RpcAccount | null)[] } }).result.value);
    }
    const preStates = rpcStates(writable, preValues);
    // Post-state is needed only for what the delta check judges: the wallet, the user's own token accounts and the temporary account.
    const judged = [USER, ...[...preStates].filter(([, s]) => s?.token?.owner === USER).map(([a]) => a), ...closedAccountsOf(decodeTransaction(first.bytes, tables))];
    const watched = [...new Set(judged)];
    note(`post-state requested for ${watched.length} accounts`);
    expect(watched.length).toBeLessThanOrEqual(10);

    // 5. Simulate without our limit to learn the units, then with 1.2x and the post-state of the same accounts.
    const simOptions = { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed' };
    const sim1 = simValue(await providerRpc(PROVIDER, rpc(1, 'simulateTransaction', [first.base64, simOptions]), BROWSER));
    note(`simulate (no limit): err=${errText(sim1)}, units=${sim1.unitsConsumed}, size=${first.size}`);
    expect(sim1.err).toBeNull();
    const limit = Math.min(Math.ceil(((sim1.unitsConsumed ?? 0) * 6) / 5), 1_400_000);
    const finalTx = assembleV0({ feePayer: USER, blockhash: parts.blockhash, lastValidBlockHeight: parts.lastValidBlockHeight, instructions: [setComputeUnitLimit(limit), ...parts.instructions], lookupTables: tables });
    const finalBody = rpc(1, 'simulateTransaction', [finalTx.base64, { ...simOptions, accounts: { addresses: watched, encoding: 'base64' } }]);
    const sim2 = await providerRpc(PROVIDER, finalBody, BROWSER);
    capture('solana-rpc', 'simulate-xorca-sale', {
      origin: PROVIDER, method: 'POST', path: '/', requestBody: finalBody, script: SCRIPT,
      note: 'simulation of the fresh sale (our compute limit added) with the post-state of the wallet, the user\'s token accounts and the temporary account, through PublicNode',
      response: responseBlock(sim2.status, sim2.headers, sim2.text),
    });
    const v2 = simValue(sim2);
    note(`simulate (limit ${limit}): err=${errText(v2)}, units=${v2.unitsConsumed}, size=${finalTx.size}`);
    expect(v2.err).toBeNull();

    // 6. Policy and delta check, with terms from the client's own data.
    const decoded = decodeTransaction(finalTx.bytes, tables);
    const sale = clientTerms<SaleTerms>({ inputAccount, inputMint: { address: XORCA, token2022: false, transferHookProgram: null, unknownExtension: false }, requestedAmount: 528_906n, minimumReceived });
    const policy = verifyTransaction(decoded, { user: USER, purpose: 'swap', sale });
    note(`policy: ${JSON.stringify(policy)}`);
    expect(policy).toEqual({ ok: true });
    const postStates = rpcStates(watched, v2.accounts ?? []);
    const delta = checkSwapDelta({
      user: USER, tx: decoded, sale, pre: preStates, post: postStates,
      settlement: clientTerms({ feeLamports: feeLamportsOf(decoded), temporaryRentLamports: 0n, expectedClosed: new Set(closedAccountsOf(decoded)) }),
    });
    const increase = (postStates.get(USER)?.lamports ?? 0n) - (preStates.get(USER)?.lamports ?? 0n);
    note(`delta: user SOL increase ${increase} lamports; client minimum ${minimumReceived}; fee ${feeLamportsOf(decoded)}; result ${JSON.stringify(delta)}`);
    expect(delta).toEqual({ ok: true });
  });
});
