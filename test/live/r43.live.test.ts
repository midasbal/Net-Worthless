// R4.3 live (test:live): one sale of a token 4mAeCB holds (BONK), through the product's own sale controller: a fresh account read, a
// keyless quote, the server's /api/jup/build (Jupiter /swap/v2/build with the server key), the browser's check through PublicNode,
// then up to the wallet's request, which declines. Nothing is signed or sent. The holding's shape comes from the R1.1 recording;
// every figure and check is from the chain now. Requests are counted and written down, never a URL or a key.
// Notes: .raw-capture/r43-notes.txt. Needs HELIUS_API_KEY, COINGECKO_API_KEY and JUPITER_API_KEY (for /build only).
//   node --env-file=/root/long-tail/.env ./node_modules/vitest/vitest.mjs run --config vitest.live.config.mts r43
import { appendFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { createRpcCall, readWallet } from '@client/account-reader';
import { createEnrichment } from '@client/enrichment';
import { createExecutor } from '@client/executor';
import { createJupiterOrderClient } from '@client/jupiter-order';
import { createPublicNodeClient } from '@client/publicnode';
import { createSaleController } from '@client/sale-controller';
import { createWalletSession } from '@client/wallet/session';
import { yieldToBrowser } from '@client/yield-to-browser';
import { holdingsOf, valueHolding } from '@core/market';
import { computeBudgetOf, decodeTransaction, feeLamportsOf, lookupTablesFromAccounts, routeArgumentsOf, writableAccountsOf } from '@core/solana';
import { createLimiter } from '@server/api/framework';
import { createApiRoutes } from '@server/api/routes';
import { createCoinGeckoClient } from '@server/clients/coingecko';
import { createHeliusClient } from '@server/clients/helius';
import { createJupiterBuildClient } from '@server/clients/jupiter-build';
import { createHealthBoard } from '@server/health';
import { createServerIo } from '@server/io';

import { callCounts, spend } from '../../scripts/lib/fixture-io.mjs';
import { memory } from '../support/execution-world';
import { readRecorded, WALLETS } from '../support/reader';
import { registryDouble, walletDouble, type SignRequest } from '../support/wallet-double';

const note = (line: string) => appendFileSync(new URL('../../.raw-capture/r43-notes.txt', import.meta.url), `${line}\n`);
const clock = { now: () => Date.now() };
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const BONK = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';

/** Counts a request against its budgets and writes it down with what it was for. */
function counted(budgets: readonly string[], real: (input: string | URL, init?: RequestInit) => Promise<Response>, purpose: (input: string | URL, init?: RequestInit) => string) {
  return async (input: string | URL, init?: RequestInit) => {
    const line = budgets.map((b) => `${b.split(':')[0]} ${spend(b)}`).join(', ') + `: ${purpose(input, init)}`;
    try {
      const response = await real(input, init);
      note(`${line}: HTTP ${response.status}`);
      return response;
    } catch (error) {
      note(`${line}: no response (${(error as Error).name})`);
      throw error;
    }
  };
}
const rpcMethod = (_: string | URL, init?: RequestInit) => (JSON.parse(String(init?.body)) as { method: string }).method;

describe('one sale of BONK from 4mAeCB, up to the wallet’s request', () => {
  it('reviews it from live answers and stops when the wallet declines', async () => {
    note(`--- ${new Date().toISOString()}`);
    const owner = WALLETS.many;
    const direct = createServerIo('direct', () => undefined);
    const framework = createServerIo('framework', () => undefined);
    const routes = createApiRoutes({
      clock,
      limiter: createLimiter(clock),
      log: (line) => {
        if (line.status !== 200) note(`  route: ${JSON.stringify(line)}`);
      },
      helius: createHeliusClient({ apiKey: process.env['HELIUS_API_KEY'] ?? '', io: { ...direct, fetch: counted(['helius:r43'], direct.fetch, rpcMethod) } }),
      coingecko: createCoinGeckoClient({ apiKey: process.env['COINGECKO_API_KEY'] ?? '', io: { ...framework, fetch: counted(['coingecko:r43'], framework.fetch, (input) => (new URL(String(input)).pathname.includes('simple') ? 'the SOL price' : 'pricing')) } }),
      jupiterBuild: createJupiterBuildClient({ apiKey: process.env['JUPITER_API_KEY'] ?? '', io: { ...direct, fetch: counted(['jupiter:r43', 'jupiter-build:r43'], direct.fetch, () => '/swap/v2/build') } }),
      board: createHealthBoard(),
    });
    const sameOrigin = (init?: RequestInit) => ({ ...init, headers: { 'sec-fetch-site': 'same-origin', ...(init?.method === 'POST' ? { 'content-type': 'application/json' } : {}) } });
    const rpc = createRpcCall({ fetch: (_url, init) => routes.rpc(new Request('https://app.test/api/rpc', sameOrigin(init))), origin: '' });
    const build = createRpcCall({ fetch: (_url, init) => routes.build(new Request('https://app.test/api/jup/build', sameOrigin(init))), path: '/api/jup/build' });
    const enrichment = createEnrichment({ fetch: (input, init) => (String(input).startsWith('/api/cg/sol-price') ? routes.solPrice(new Request(`https://app.test${String(input)}`, sameOrigin(init))) : routes.tokens(new Request(`https://app.test${String(input)}`, sameOrigin(init)))), clock, sleep, random: Math.random });
    const order = createJupiterOrderClient({ io: { fetch: counted(['jupiter:r43'], (input, init) => fetch(input, init), () => '/swap/v2/order, keyless'), clock, sleep, random: Math.random, log: () => undefined } }).order;
    const node = createPublicNodeClient({ io: { fetch: counted(['publicnode:r43'], (input, init) => fetch(input, init), rpcMethod), clock, sleep, random: Math.random, log: () => undefined } });

    let requested: readonly SignRequest[] = [];
    const wallet = walletDouble({ addresses: [owner], sign: (inputs) => ((requested = inputs), Promise.reject(Object.assign(new Error('User rejected the request.'), { code: 4001 }))) });
    const session = createWalletSession(registryDouble([wallet.wallet]).registry);
    await session.connect('Phantom', owner);
    const executor = createExecutor({ rpc, send: async () => Promise.reject(new Error('nothing may be sent')), storage: memory(), session, clock, sleep, random: Math.random, pause: yieldToBrowser });
    const controller = createSaleController({ rpc, build, order, node, wallet: (o) => readWallet(o, { rpc, clock }), solPrice: () => enrichment.solPrice(), executor, session, clock });

    const { reading } = await readRecorded('many');
    const recorded = holdingsOf(reading.accounts).find((h) => h.mint === BONK)!;
    const market = (await enrichment.read([BONK])).readings.get(BONK)!;
    const viewed = { address: owner, ownerKind: 'wallet' as const };

    const result = await controller.review(viewed, { holding: valueHolding(recorded, market), rowQuote: null });
    if (result.kind !== 'review') {
      note(`review: ${result.kind}: ${result.explanation}`);
      throw new Error(result.explanation);
    }
    const { review } = result;
    note(`review: amount ${review.amount} (whole account ${review.emptiesAccount}); expected ${review.expectedLamports}, minimum ${review.minimumLamports}, slippage ${review.slippageBps} bps, fee ${review.feeLamports}; loss ${review.priceLoss?.toFixed() ?? 'unknown'}; confirm impact ${review.confirmImpact !== null}`);
    for (const line of review.lines) note(`line: ${line}`);

    const outcome = await controller.confirm(viewed, review);
    note(`confirm: ${outcome.kind}: ${outcome.explanation}`);
    const bytes = requested[0]?.transaction;
    if (bytes) {
      const references = decodeTransaction(bytes).lookupReferences;
      const rows = (await rpc({ method: 'getMultipleAccounts', addresses: [...new Set(references.map((r) => r.table))] })) as { value: { owner: string; data: [string, string] }[] };
      const tables = lookupTablesFromAccounts([...new Set(references.map((r) => r.table))].map((address, i) => ({ address, owner: rows.value[i]!.owner, data: Uint8Array.from(Buffer.from(rows.value[i]!.data[0], 'base64')) })));
      const tx = decodeTransaction(bytes, tables);
      const route = routeArgumentsOf(tx)!;
      note(`wallet asked: ${bytes.length} bytes, ${tx.instructions.length} instructions, ${writableAccountsOf(tx).length} writable accounts, ${references.length} lookup tables; route in ${route.inAmount}, quoted out ${route.quotedOutAmount}, ${route.steps} steps; budget ${JSON.stringify(computeBudgetOf(tx), (_, v: unknown) => (typeof v === 'bigint' ? String(v) : v))}; fee ${feeLamportsOf(tx)}`);
    }
    const used = callCounts() as Record<string, number>;
    note(`totals: Helius ${used['helius:r43'] ?? 0}, Jupiter ${used['jupiter:r43'] ?? 0} (build ${used['jupiter-build:r43'] ?? 0}), CoinGecko ${used['coingecko:r43'] ?? 0}, PublicNode ${used['publicnode:r43'] ?? 0}`);
    expect([outcome.kind, wallet.calls.length]).toEqual(['not-signed', 1]);
  }, 200_000);
});
