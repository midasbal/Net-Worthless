// Every route of the server surface, built from its dependencies (roadmap R0.8, planning/R08_DESIGN.md). The files under
// src/app/api/ are one line each; the tests build these handlers with injected clients.
import 'server-only';

import { API, PROGRAM_IDS } from '@core/constants';
import type { Clock } from '@core/io';
import { parseU64 } from '@core/money';
import { programErrorCategory } from '@core/simulation-failure';
import { fromBase64, simulationProblems } from '@core/solana';
import { UpstreamError } from '@core/upstream-error';
import type { CoinGeckoClient } from '../clients/coingecko';
import type { HeliusClient } from '../clients/helius';
import type { JupiterBuildClient } from '../clients/jupiter-build';
import type { CoinIndex } from '../coin-index';
import type { HealthBoard } from '../health';
import { relayTransaction, type RelayDeps } from '../relay-guard';
import { buildSale, type SaleBuildDeps } from '../sale-builder';
import { transactionBytes } from './transaction-text';
import { ApiError, createRoute, type Limiter, type RouteLogLine } from './framework';
import { buildInput, listingsInput, mintQuery, noInput, ohlcvQuery, rpcEnvelope, rpcInput, RPC_METHODS, sendInput, tokensInput, type RpcInput } from './inputs';
import type { z } from 'zod';

export interface ApiDeps {
  readonly clock: Clock;
  readonly limiter: Limiter;
  readonly log: (line: RouteLogLine) => void;
  readonly helius: Pick<HeliusClient, 'call'>;
  readonly coingecko: Pick<CoinGeckoClient, 'tokensMulti' | 'tokenInfo' | 'tokenPools' | 'poolOhlcvPage' | 'solPrice' | 'unavailable'>;
  /** The index of coins CoinGecko lists with a Solana address (R-N2). Without one the listings route says it is not ready. */
  readonly listings?: Pick<CoinIndex, 'lookup' | 'warm'>;
  readonly jupiterBuild: Pick<JupiterBuildClient, 'build'>;
  readonly board: HealthBoard;
}

const PUBLIC = (seconds: number) => `public, s-maxage=${seconds}, stale-while-revalidate=${seconds * 2}`;
const PROGRAM = { token: PROGRAM_IDS.token, 'token-2022': PROGRAM_IDS.token2022 } as const;

export function createApiRoutes(deps: ApiDeps) {
  const route = { clock: deps.clock, limiter: deps.limiter, log: deps.log };
  const { helius } = deps;

  async function readAccounts(addresses: readonly string[]) {
    const result = await helius.call('getMultipleAccounts', [addresses, { encoding: 'base64', commitment: 'confirmed' }]);
    return result.value.map((account) => (account === null ? null : { owner: account.owner, data: fromBase64(account.data[0]) }));
  }
  async function simulate(base64: string, addresses: readonly string[] = []) {
    return helius.call('simulateTransaction', [base64, { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed', ...(addresses.length > 0 ? { accounts: { encoding: 'base64', addresses } } : {}) }]);
  }

  async function rpc(input: RpcInput): Promise<unknown> {
    switch (input.method) {
      case 'getTokenAccountsByOwnerV2':
        // One page, base64 (we decode the bytes ourselves), with the slot of the page; the cursor comes from the previous page.
        return helius.call('getTokenAccountsByOwnerV2', [input.owner, { programId: PROGRAM[input.program] }, { encoding: 'base64', commitment: 'confirmed', limit: API.accountsPageLimit, withContext: true, ...(input.paginationKey === undefined ? {} : { paginationKey: input.paginationKey }) }]);
      case 'getBalance':
        return helius.call('getBalance', [input.owner, { commitment: 'confirmed' }]);
      case 'getMultipleAccounts':
        return helius.call('getMultipleAccounts', [input.addresses, { encoding: 'base64', commitment: 'confirmed' }]);
      case 'simulateTransaction': {
        // The browser's close and burn+close transactions only: any other program, a lookup table or an oversize transaction is
        // refused before an upstream call, and what is simulated is the canonical encoding of the bytes that were checked.
        const { bytes, canonical } = transactionBytes(input.transaction);
        const problems = simulationProblems(bytes);
        if (problems.length > 0) throw new ApiError('rejected', { reasons: problems });
        return simulate(canonical, input.accounts);
      }
      case 'getSignatureStatuses':
        return helius.call('getSignatureStatuses', [input.signatures, { searchTransactionHistory: true }]);
      case 'getLatestBlockhash':
        return helius.call('getLatestBlockhash', [{ commitment: 'confirmed' }]);
      case 'getBlockHeight':
        return helius.call('getBlockHeight', [{ commitment: 'confirmed' }]);
      case 'getTransaction':
        return helius.call('getTransaction', [input.signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }]);
      case 'getPriorityFeeEstimate':
        return helius.call('getPriorityFeeEstimate', [{ accountKeys: input.accountKeys, options: { recommended: true } }]);
    }
  }

  const saleDeps: SaleBuildDeps = {
    build: (request) => deps.jupiterBuild.build(request),
    readAccounts,
    simulate: async (base64) => {
      let result: Awaited<ReturnType<typeof simulate>>;
      try {
        result = await simulate(base64);
      } catch (error) {
        // Which kind of failure and the RPC's number: never its message, which may repeat the URL with the key in it.
        if (error instanceof UpstreamError && error.code !== 'rate_limited') throw new ApiError('simulation_unavailable', { category: error.code, ...(error.rpcCode === undefined ? {} : { rpcCode: error.rpcCode }) });
        throw error;
      }
      const failed = result.value.err !== null && result.value.err !== undefined;
      return { failed, ...(failed ? { category: programErrorCategory(result.value.err) } : {}), unitsConsumed: result.value.unitsConsumed };
    },
  };
  const relayDeps: RelayDeps = {
    readAccounts,
    send: (base64) => helius.call('sendTransaction', [base64, { encoding: 'base64', skipPreflight: false, preflightCommitment: 'confirmed', maxRetries: 0 }]),
  };

  return {
    rpc: createRoute(route, {
      name: 'rpc',
      method: 'POST',
      group: 'rpc',
      checkOrigin: true,
      bodyCap: API.bodyCapBytes.rpc,
      input: rpcEnvelope as z.ZodType<Record<string, unknown>>,
      cache: 'no-store',
      run: async (envelope) => {
        const method = envelope['method'];
        if (!(RPC_METHODS as readonly unknown[]).includes(method)) throw new ApiError('rpc_method_not_allowed');
        const parsed = rpcInput.safeParse(envelope);
        if (!parsed.success) throw new ApiError('bad_request');
        return rpc(parsed.data);
      },
    }),
    send: createRoute(route, { name: 'send', method: 'POST', group: 'send', checkOrigin: true, bodyCap: API.bodyCapBytes.send, input: sendInput, cache: 'no-store', run: (input) => relayTransaction(input, relayDeps) }),
    build: createRoute(route, {
      name: 'jup-build',
      method: 'POST',
      group: 'build',
      checkOrigin: true,
      bodyCap: API.bodyCapBytes.build,
      input: buildInput,
      cache: 'no-store',
      run: (input) => buildSale({ inputMint: input.inputMint, outputMint: input.outputMint, amount: parseU64(input.amount), taker: input.taker, slippageBps: input.slippageBps }, saleDeps),
    }),
    tokens: createRoute(route, { name: 'cg-tokens', method: 'POST', group: 'coingecko', checkOrigin: true, bodyCap: API.bodyCapBytes.coingecko, input: tokensInput, cache: 'no-store', run: async (input) => {
        // The wallet is being priced: the index of listed coins is wanted next, so it starts loading now (never waited for).
        deps.listings?.warm();
        return deps.coingecko.tokensMulti(input.mints, { inactiveSource: input.inactiveSource === true });
      },
    }),
    /**
     * What CoinGecko lists among these holdings: no upstream request is made for it, and it never waits for one. With no index
     * yet it answers `ready: false` and the browser asks again. While CoinGecko is unavailable it says so, as the other routes do.
     */
    listings: createRoute(route, {
      name: 'cg-listings',
      method: 'POST',
      group: 'coingecko',
      checkOrigin: true,
      bodyCap: API.bodyCapBytes.listings,
      input: listingsInput,
      cache: 'no-store',
      run: async (input) => {
        if (deps.coingecko.unavailable()) throw new UpstreamError('coingecko', 'breaker_open');
        const found = deps.listings?.lookup(input.tokens) ?? null;
        return found === null ? { ready: false, results: [] } : { ready: true, results: found };
      },
    }),
    tokenInfo: createRoute(route, { name: 'cg-token-info', method: 'GET', group: 'coingecko', checkOrigin: true, queryParams: ['mint'], input: mintQuery, cache: PUBLIC(API.cacheSeconds.tokenInfo), run: (input) => deps.coingecko.tokenInfo(input.mint) }),
    tokenPools: createRoute(route, { name: 'cg-token-pools', method: 'GET', group: 'coingecko', checkOrigin: true, queryParams: ['mint'], input: mintQuery, cache: (pools) => ((pools as { state?: string }).state === 'ok' ? PUBLIC(API.cacheSeconds.tokenPools) : 'no-store'), run: (input) => deps.coingecko.tokenPools(input.mint) }),
    poolOhlcv: createRoute(route, {
      name: 'cg-pool-ohlcv',
      method: 'GET',
      group: 'coingecko',
      checkOrigin: true,
      queryParams: ['pool', 'mint', 'before'],
      input: ohlcvQuery,
      // Pages of days gone by do not change; the newest page does.
      cache: (_candles, input) => PUBLIC(input.before !== undefined && parseInt(input.before, 10) < deps.clock.now() / 1000 - 2 * 86_400 ? API.cacheSeconds.poolOhlcvOlder : API.cacheSeconds.poolOhlcv),
      run: (input) => deps.coingecko.poolOhlcvPage(input.pool, input.mint, input.before === undefined ? undefined : parseInt(input.before, 10)),
    }),
    solPrice: createRoute(route, { name: 'cg-sol-price', method: 'GET', group: 'coingecko', checkOrigin: true, queryParams: [], input: noInput, cache: PUBLIC(API.cacheSeconds.solPrice), run: () => deps.coingecko.solPrice() }),
    health: createRoute(route, { name: 'health', method: 'GET', group: 'health', checkOrigin: false, queryParams: [], input: noInput, cache: 'no-store', run: async () => deps.board.report() }),
  };
}
export type ApiRoutes = ReturnType<typeof createApiRoutes>;
