// R0.7 live run (single, cheap; never part of CI): one smoke call per client path through the REAL clients, one OHLCV page
// pair across a boundary, and the R0.6 sale check re-run through the new clients and `verifySale`. Budgets for this run:
// CoinGecko 12, Helius 10, Jupiter 4, PublicNode 8. Nothing is sent: every transaction is built, simulated and judged only.
//   node --env-file=/root/long-tail/.env ./node_modules/vitest/vitest.mjs run --config vitest.live.config.mts test/live/r07.live.test.ts
// The keys are read by name here and handed to the clients; no key and no Helius URL is printed or saved (the recorder drops
// the query string of every Helius request, and `capture` refuses a file that contains a key value).
import { appendFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { createJupiterOrderClient } from '@client/jupiter-order';
import { createPublicNodeClient, type RawAccount } from '@client/publicnode';
import { checkSaleTwice } from '@client/sale-check';
import { WRAPPED_SOL_MINT } from '@core/constants';
import type { Fetch, UpstreamIo } from '@core/io';
import {
  accountStateFromRaw,
  assembleV0,
  base58Of32Bytes,
  clientTerms,
  closedAccountsOf,
  decodeTransaction,
  lookupTablesFromAccounts,
  minimumReceivedFor,
  setComputeUnitLimit,
  verifySale,
  writableAccountsOf,
  type AccountState,
  type SaleTerms,
} from '@core/solana';
import { createCoinGeckoClient } from '@server/clients/coingecko';
import { createHeliusClient } from '@server/clients/helius';
import { createJupiterBuildClient } from '@server/clients/jupiter-build';

import { capture, pickHeaders, responseBlock, spend } from '../../scripts/lib/fixture-io.mjs';
import { redact } from '../../scripts/lib/secrets.mjs';
import { loadFixture } from '../support/fixtures';
import { recordedAccounts, USER } from '../support/solana';

const SCRIPT = 'test/live/r07.live.test.ts';
const NOTES = new URL('../../.raw-capture/r07-notes.txt', import.meta.url);
const note = (line: string) => appendFileSync(NOTES, `${redact(line)}\n`);

const GOFX = 'GFX1ZjR2P15tmrSwow6FjyDYcEkoFb4p4gJCpLBjaxHD';
const UST_MINT = (loadFixture('coingecko', 'token-pools-ust-page1').provenance.path.match(/tokens\/([^/]+)\/pools/) ?? [])[1] ?? '';
const UNKNOWN_MINT = (loadFixture('coingecko', 'token-pools-unknown-404').provenance.path.match(/tokens\/([^/]+)\/pools/) ?? [])[1] ?? '';
const XORCA = 'xorcaYqbXUNz3474ubUMJAdu2xgPsew3rUCe5ughT3N';
const TIDY = 'GfE9RfiszsSiXiryNM4JsuncczLoCGHqCFod2gK1kwCk';
const SWAP_SIGNATURE = '5UDHuWsommHxdb2XbVyHvYM4GgiPhEBWKJcamgw6J9nNJn8XrBodUt1pNxRxyzti6YvUqfNuJTsvYqfGy6kXD67L';
const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';

const key = (name: 'COINGECKO_API_KEY' | 'HELIUS_API_KEY' | 'JUPITER_API_KEY'): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
};

/** The next request is also saved as a fixture (the query string of a Helius request is never saved). */
let pending: { upstream: 'coingecko' | 'helius'; name: string; note: string } | undefined;

function liveFetch(budget: string): Fetch {
  return async (input, init) => {
    spend(budget);
    const response = await fetch(input, init);
    if (pending) {
      const target = pending;
      pending = undefined;
      const url = new URL(String(input));
      const text = await response.clone().text();
      capture(target.upstream, target.name, {
        origin: url.origin,
        method: init?.method ?? 'GET',
        path: url.pathname,
        query: target.upstream === 'helius' ? {} : Object.fromEntries(url.searchParams),
        ...(typeof init?.body === 'string' ? { requestBody: JSON.parse(init.body) as unknown } : {}),
        script: SCRIPT,
        note: target.note,
        response: responseBlock(response.status, pickHeaders(response.headers), redact(text)),
      });
    }
    return response;
  };
}

const liveIo = (budget: string): UpstreamIo => ({
  fetch: liveFetch(budget),
  clock: { now: () => Date.now() },
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  random: Math.random,
  log: (line) => note(`log ${JSON.stringify(line)}`),
});

describe('CoinGecko client, live (server only)', () => {
  const client = () => createCoinGeckoClient({ apiKey: key('COINGECKO_API_KEY'), io: liveIo('coingecko:r07') });

  it('answers every endpoint of SPEC 5, pages OHLCV across a boundary, and maps an unknown token to not_found', async () => {
    const cg = client();
    const mints = [GOFX, UST_MINT];
    const { read: tokens, unreadable, unlisted } = await cg.tokensMulti(mints);
    note(`tokensMulti: ${tokens.length} rows, priced ${tokens.filter((t) => t.priceUsd !== null).length}, unreadable ${unreadable.length}, unlisted ${unlisted.length}`);
    expect(tokens.map((t) => t.mint).sort()).toEqual([...mints].sort());
    const pool = tokens.find((t) => t.mint === GOFX)?.topPools[0];
    expect(pool?.address).toBeDefined();

    const idle = await cg.tokensMulti(mints, { inactiveSource: true });
    expect(idle.read.length).toBeGreaterThan(0);
    const info = await cg.tokenInfo(GOFX);
    expect(info.mint).toBe(GOFX);
    const pools = await cg.tokenPools(UST_MINT);
    note(`tokenPools(UST) page 1: ${pools.pools.length} pools, ${pools.state}`);
    expect(pools.pools.length).toBeGreaterThan(6);
    await expect(cg.tokenPools(UNKNOWN_MINT)).rejects.toMatchObject({ code: 'not_found' });

    pending = { upstream: 'coingecko', name: 'simple-price-sol', note: 'SOL price in USD (JSON number) from the Pro host with the key; also the circuit breaker\'s fixed probe' };
    const sol = await cg.solPrice();
    expect(sol.doubleSourced).toBe(true);
    note(`solPrice: ${sol.value.toFixed()}`);

    // One page pair across a boundary: the second page must repeat the oldest candle of the first (inclusive before_timestamp).
    const first = await cg.poolOhlcvPage(pool?.address ?? '', GOFX);
    const oldest = Math.min(...first.map((c) => c.timestamp));
    const second = await cg.poolOhlcvPage(pool?.address ?? '', GOFX, oldest);
    note(`ohlcv pair: first ${first.length} candles, second ${second.length}; boundary repeated=${second[0]?.timestamp === oldest}`);
    expect(second[0]?.timestamp).toBe(oldest);
    expect(cg.attempts()).toBeLessThanOrEqual(12);
    expect(cg.unavailable()).toBe(false);
  });
});

describe('Helius client, live (server only)', () => {
  it('answers each allowlisted read through the real client, and no key or URL appears in anything it says', async () => {
    const helius = createHeliusClient({ apiKey: key('HELIUS_API_KEY'), io: liveIo('helius:r07') });
    const accounts = await helius.call('getTokenAccountsByOwnerV2', [TIDY, { programId: TOKEN_PROGRAM }, { encoding: 'base64', commitment: 'confirmed', limit: 1000, withContext: true }]);
    note(`getTokenAccountsByOwnerV2(tidy): ${accounts.value.accounts.length} accounts`);
    expect(accounts.value.accounts.length).toBeGreaterThan(0);
    const record = <T>(name: string, run: () => Promise<T>): Promise<T> => {
      pending = { upstream: 'helius', name, note: `${name}: a read through the real client (R0.7 live run)` };
      return run();
    };
    expect((await record('rpc-getbalance', () => helius.call('getBalance', [TIDY, { commitment: 'confirmed' }]))).value).toBeGreaterThan(0);
    expect((await record('rpc-getlatestblockhash', () => helius.call('getLatestBlockhash', [{ commitment: 'confirmed' }]))).value.blockhash.length).toBeGreaterThan(30);
    expect(await record('rpc-getblockheight', () => helius.call('getBlockHeight', [{ commitment: 'confirmed' }]))).toBeGreaterThan(0);
    const statuses = await record('rpc-getsignaturestatuses', () => helius.call('getSignatureStatuses', [[SWAP_SIGNATURE], { searchTransactionHistory: true }]));
    note(`getSignatureStatuses: ${JSON.stringify(statuses.value[0] === null ? null : { status: statuses.value[0]?.confirmationStatus })}`);
    const multiple = await record('rpc-getmultipleaccounts', () => helius.call('getMultipleAccounts', [[TIDY, TOKEN_PROGRAM], { encoding: 'base64', commitment: 'confirmed' }]));
    expect(multiple.value).toHaveLength(2);
    const fee = await record('rpc-getpriorityfeeestimate', () => helius.call('getPriorityFeeEstimate', [{ accountKeys: [TOKEN_PROGRAM], options: { recommended: true } }]));
    note(`getPriorityFeeEstimate: ${JSON.stringify(fee)}`);
    expect(helius.attempts()).toBeLessThanOrEqual(10);
  });
});

describe('Jupiter clients and the sale check, live', () => {
  it('quotes in the browser client (and maps an unroutable token to noQuote), builds on the server, and verifies the sale through PublicNode with verifySale', async () => {
    const order = createJupiterOrderClient({ io: liveIo('jupiter:r07') });
    const quote = await order.order({ inputMint: XORCA, outputMint: WRAPPED_SOL_MINT, amount: 528_906n });
    expect(quote.kind).toBe('ok');
    if (quote.kind !== 'ok') return;
    note(`order(xORCA): out ${quote.outAmount}, impact ${quote.priceImpact?.toFixed() ?? 'none'}, router ${quote.router}`);
    expect(await order.order({ inputMint: GOFX, outputMint: WRAPPED_SOL_MINT, amount: 1_000_000n })).toEqual({ kind: 'noQuote' });

    const builder = createJupiterBuildClient({ apiKey: key('JUPITER_API_KEY'), io: liveIo('jupiter:r07') });
    const node = createPublicNodeClient({ io: liveIo('publicnode:r07') });
    const inputAccount = recordedAccounts('accounts-spam-heavy-spl').find((a) => a.mint === XORCA)?.pubkey ?? '';
    const sale = clientTerms<SaleTerms>({
      user: USER,
      inputAccount,
      inputMint: { address: XORCA, token2022: false, transferHookProgram: null, unknownExtension: false },
      requestedAmount: 528_906n,
      minimumReceived: minimumReceivedFor(quote.outAmount, 100n),
    });

    // One attempt: a fresh build, the lookup tables and every writable account read through PublicNode, two simulations.
    const attempt = async () => {
      const built = await builder.build({ inputMint: XORCA, outputMint: WRAPPED_SOL_MINT, amount: 528_906n, taker: USER, slippageBps: 100 });
      if (built.kind !== 'ok') throw new Error('no quote at build time');
      const tableAccounts = await node.getMultipleAccounts(built.tableAddresses);
      const tables = lookupTablesFromAccounts(built.tableAddresses.map((address, i) => ({ address, owner: tableAccounts[i]?.owner ?? '', data: tableAccounts[i]?.data ?? new Uint8Array() })));
      const base = { feePayer: USER, blockhash: built.parts.blockhash, lastValidBlockHeight: built.parts.lastValidBlockHeight, lookupTables: tables };
      const first = assembleV0({ ...base, instructions: built.parts.instructions });
      const writable = writableAccountsOf(decodeTransaction(first.bytes, tables));
      const toState = (address: string, raw: RawAccount | null): AccountState | null => (raw === null ? null : accountStateFromRaw({ address, lamports: raw.lamports, owner: raw.owner, data: raw.data, decodeAddress: base58Of32Bytes }));
      const preRaw = await node.getMultipleAccounts(writable);
      const pre = new Map(writable.map((a, i) => [a, toState(a, preRaw[i] ?? null)] as const));
      const units = (await node.simulateTransaction(first.base64)).unitsConsumed ?? 0;
      const final = assembleV0({ ...base, instructions: [setComputeUnitLimit(Math.min(Math.ceil((units * 6) / 5), 1_400_000)), ...built.parts.instructions] });
      const decoded = decodeTransaction(final.bytes, tables);
      const judged = [...new Set([USER, ...[...pre].filter(([, s]) => s?.token?.owner === USER).map(([a]) => a), ...closedAccountsOf(decoded)])];
      const sim = await node.simulateTransaction(final.base64, judged);
      if (sim.err !== null) throw new Error('simulation failed');
      const post = new Map(judged.map((a, i) => [a, toState(a, sim.accounts[i] ?? null)] as const));
      const verdict = verifySale(decoded, sale, pre, post);
      note(`attempt: ${writable.length} writable accounts, ${units} CU, verdict ${JSON.stringify(verdict)}`);
      return verdict;
    };
    const result = await checkSaleTwice(attempt);
    note(`checkSaleTwice: ${JSON.stringify(result)}`);
    expect(result).toEqual({ kind: 'verified' });
  });
});
