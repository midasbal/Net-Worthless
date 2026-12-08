// R4.2 live (test:live): the burn plan for the tokens of 4mAeCB the gate still approves, up to the wallet's request. The wallet's
// accounts are the R1.1 recording WITHOUT its empty accounts, as if the closing step had been done (it cannot be, here). CoinGecko,
// Jupiter and the simulation are the real ones, now. The wallet declines: nothing is signed or sent. At most 10 requests each of
// Helius, CoinGecko and keyless Jupiter; every one is written down, never a URL or a key. Notes: .raw-capture/r42-notes.txt.
//   node --env-file=/root/long-tail/.env ./node_modules/vitest/vitest.mjs run --config vitest.live.config.mts r42
import { appendFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { createRpcCall, readWallet, type RpcCall } from '@client/account-reader';
import { createBurnController } from '@client/burn-controller';
import { createEnrichment } from '@client/enrichment';
import { createExecutor } from '@client/executor';
import { createJupiterOrderClient } from '@client/jupiter-order';
import { createMarketRecords } from '@client/market-record';
import { createQuoteScheduler } from '@client/quote-scheduler';
import { createWalletSession } from '@client/wallet/session';
import { yieldToBrowser } from '@client/yield-to-browser';
import type { Mint } from '@core/address';
import type { QuoteResult } from '@core/domain';
import { computeBudgetOf, decodeTransaction } from '@core/solana';
import { createLimiter } from '@server/api/framework';
import { createApiRoutes } from '@server/api/routes';
import { createCoinGeckoClient } from '@server/clients/coingecko';
import { createHeliusClient } from '@server/clients/helius';
import { createJupiterBuildClient } from '@server/clients/jupiter-build';
import { createHealthBoard } from '@server/health';
import { createServerIo } from '@server/io';

import { callCounts, spend } from '../../scripts/lib/fixture-io.mjs';
import { memory } from '../support/execution-world';
import { readerOver, recordedAnswers, WALLETS } from '../support/reader';
import { registryDouble, walletDouble, type SignRequest } from '../support/wallet-double';

const note = (line: string) => appendFileSync(new URL('../../.raw-capture/r42-notes.txt', import.meta.url), `${line}\n`);
const clock = { now: () => Date.now() };
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
/** R3.4's approvals that survived the 90-day rule (R3.5) and the program-minted rule (R4.1). */
const APPROVED = ['7fUfr9', 'AZHXFR', 'FbRm3b', 'SH1PDp'];

/** Counts each request against its budget and writes it down with what it was for. */
function counted(upstream: 'helius' | 'coingecko' | 'jupiter', real: (input: string | URL, init?: RequestInit) => Promise<Response>, purpose: (input: string | URL, init?: RequestInit) => string) {
  return async (input: string | URL, init?: RequestInit) => {
    const line = `${upstream} ${spend(`${upstream}:r42`)}: ${purpose(input, init)}`;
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

describe('the burn plan for 4mAeCB, up to the wallet’s request', () => {
  it('gates the approved tokens, reviews them, gates again and builds the burns', async () => {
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
      helius: createHeliusClient({ apiKey: process.env['HELIUS_API_KEY'] ?? '', io: { ...direct, fetch: counted('helius', direct.fetch, (_, init) => (JSON.parse(String(init?.body)) as { method: string }).method) } }),
      coingecko: createCoinGeckoClient({ apiKey: process.env['COINGECKO_API_KEY'] ?? '', io: { ...framework, fetch: counted('coingecko', framework.fetch, (input) => (new URL(String(input)).pathname.includes('/pools') ? 'the pools of one token' : 'pricing')) } }),
      jupiterBuild: createJupiterBuildClient({ apiKey: 'not-used-in-r42', io: framework }),
      board: createHealthBoard(),
    });
    const call = (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(`https://app.test${String(input)}`, { ...init, ...(init?.method === 'POST' ? { headers: { 'content-type': 'application/json' } } : {}) });
      if (String(input).startsWith('/api/cg/token-pools')) return routes.tokenPools(request);
      return String(input).startsWith('/api/cg/pool-ohlcv') ? routes.poolOhlcv(request) : routes.tokens(request);
    };
    const enrichment = createEnrichment({ fetch: call, clock, sleep, random: Math.random });
    const records = createMarketRecords({ fetch: call, clock, sleep, random: Math.random });
    const jupiter = createJupiterOrderClient({
      io: { fetch: counted('jupiter', (input, init) => fetch(input, init), (input) => `a quote for ${new URL(String(input)).searchParams.get('inputMint')?.slice(0, 6)}`), clock, sleep, random: Math.random, log: () => undefined },
    });

    // The recorded accounts, the live chain for what is checked just before signing.
    const recorded = readerOver(recordedAnswers('many'));
    const live = createRpcCall({ fetch: (_url, init) => routes.rpc(new Request('https://app.test/api/rpc', init)), origin: '' });
    const rpc: RpcCall = async (body) => {
      const method = String(body['method']);
      if (method === 'getTokenAccountsByOwnerV2') return recorded.rpc(body);
      if (method === 'getLatestBlockhash') return { value: { blockhash: '1'.repeat(32), lastValidBlockHeight: 1 } };
      if (method === 'getMultipleAccounts') {
        try {
          return await recorded.rpc(body);
        } catch {
          // not a recorded read
        }
      }
      const result = await live(body);
      if (method === 'simulateTransaction') {
        const { value } = result as { value: { err: unknown; unitsConsumed?: number; logs?: string[] } };
        note(`  simulation: error ${JSON.stringify(value.err)}, ${value.unitsConsumed} units`);
      }
      return result;
    };
    const wallet = async () => {
      const reading = await readWallet(owner, { rpc, clock });
      return { ...reading, accounts: reading.accounts.filter((a) => a.amount !== 0n) };
    };

    let requested: readonly SignRequest[] = [];
    const double = walletDouble({ addresses: [owner], sign: (inputs) => ((requested = inputs), Promise.reject(Object.assign(new Error('User rejected the request.'), { code: 4001 }))) });
    const session = createWalletSession(registryDouble([double.wallet]).registry);
    await session.connect('Phantom', owner);
    const deps = { rpc, clock, session, sleep, random: Math.random, pause: yieldToBrowser };
    const executor = createExecutor({ ...deps, storage: memory(), send: async () => Promise.reject(new Error('nothing may be sent')) });
    const market = async (mints: readonly string[]) => (await enrichment.read(mints)).readings;
    const controller = createBurnController({ wallet, market, quotes: createQuoteScheduler({ order: jupiter.order, clock, sleep }), records: (mint) => records.record(mint, 'recent'), clock, executor, session, coingecko: () => ({ unavailable: false, keyEnded: false }) });

    const reading = await wallet();
    const mints = APPROVED.map((prefix) => reading.accounts.find((a) => a.mint?.startsWith(prefix))!.mint!) as Mint[];
    const readings = await market(mints);
    controller.open({ address: owner, ownerKind: 'wallet' }, { accounts: reading.accounts, readings, quotes: new Map(mints.map((m) => [m as string, { kind: 'skipped', reason: 'unlisted' } as QuoteResult])) });
    await controller.check(mints);
    for (const mint of mints) {
      const row = controller.getState().rows.find((r) => r.mint === mint)!;
      note(`checked ${mint}: ${row.state}: ${row.text}`);
      controller.tick(mint, true);
    }
    const reviewed = await controller.review();
    if (reviewed.kind !== 'review') throw new Error(reviewed.explanation);
    const { review } = reviewed;
    for (const item of review.items) note(`would destroy ${item.amount} of ${item.mint} (unlisted ${item.unlisted}, value ${item.valueUsd?.toFixed() ?? 'none'}), rent ${item.rentLamports}; type "${item.required?.text}"`);
    note(`rent returned ${review.rentLamports}; fee ceiling ${review.maxFeeLamports}; close first ${review.closeFirst?.accounts.length ?? 0}`);
    for (const line of review.lines) note(`line: ${line}`);

    const result = await controller.confirm(review, new Map(review.items.flatMap((i) => (i.required ? [[i.mint, i.required.text] as const] : []))));
    for (const r of requested) {
      const tx = decodeTransaction(r.transaction);
      const burns = tx.instructions.filter((i) => i.data[0] === 15).length;
      const closes = tx.instructions.filter((i) => i.data[0] === 9).length;
      note(`wallet asked: ${burns} burns, ${closes} closes, ${r.transaction.length} bytes, budget ${JSON.stringify(computeBudgetOf(tx), (_, v: unknown) => (typeof v === 'bigint' ? String(v) : v))}`);
    }
    note(`result: ${result.kind}: ${result.explanation}; kept ${JSON.stringify(result.kept)}`);
    const used = callCounts() as Record<string, number>;
    note(`Helius ${used['helius:r42'] ?? 0}, CoinGecko ${used['coingecko:r42'] ?? 0}, Jupiter ${used['jupiter:r42'] ?? 0}`);
    expect([result.kind, result.burned]).toEqual(['nothing-burned', []]);
  }, 240_000);
});
