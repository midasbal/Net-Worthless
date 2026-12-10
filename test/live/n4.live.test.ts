// route_v2 live (test:live): item 5 of the route_v2 task. Two sales are reviewed through the product's sale controller up to the
// wallet's request, which declines: (1) the partial sale of 4mAeCB's EPCT (Jupiter built it as route_v2 and the verifier refused it),
// (2) an ordinary liquid sale, through whichever route Jupiter picks. Nothing is signed or sent. Requests are counted and written
// down, never a URL or a key. Notes: .raw-capture/n4-notes.txt. Needs HELIUS_API_KEY and JUPITER_API_KEY (for /build only).
//   node --env-file=/root/long-tail/.env ./node_modules/vitest/vitest.mjs run --config vitest.live.config.mts n4
import { appendFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { createRpcCall, readWallet, ReadError } from '@client/account-reader';
import { createEnrichment } from '@client/enrichment';
import { createExecutor } from '@client/executor';
import { createJupiterOrderClient } from '@client/jupiter-order';
import { createPublicNodeClient } from '@client/publicnode';
import { createQuoteScheduler } from '@client/quote-scheduler';
import { createSaleController } from '@client/sale-controller';
import { createWalletSession } from '@client/wallet/session';
import { yieldToBrowser } from '@client/yield-to-browser';
import type { Mint } from '@core/address';
import { PROGRAM_IDS } from '@core/constants';
import { classify } from '@core/classify';
import { UNCHECKED, valueHolding } from '@core/market';
import { baseUnits } from '@core/money';
import { partSaleOffer } from '@core/part-sale';
import { decodeTransaction, feeLamportsOf } from '@core/solana';
import { wireApi } from '@server/api/server-routes';
import { parseServerEnv } from '@server/env';
import { createServerIo } from '@server/io';

import { callCounts, spend } from '../../scripts/lib/fixture-io.mjs';
import { memory } from '../support/execution-world';
import { readRecorded, WALLETS } from '../support/reader';
import { registryDouble, walletDouble, type SignRequest } from '../support/wallet-double';

const note = (line: string) => appendFileSync(new URL('../../.raw-capture/n4-notes.txt', import.meta.url), `${line}\n`);
const clock = { now: () => Date.now() };
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const EPCT = 'CvB1ztJvpYQPvdPBePtRzjL4aQidjydtUz61NWgcgQtP' as Mint;
const CLOUD = 'CLoUDKc4Ane7HeQcPpE3YHnznRxhMimJ4MyaUqyHFzAu' as Mint;

/** Spends a request against its budgets by who it goes to, writes down what it was for, and sends it. Never a URL or a key. */
function counting(real: (input: string | URL, init?: RequestInit) => Promise<Response>) {
  return async (input: string | URL, init?: RequestInit) => {
    const host = new URL(String(input), 'https://app.test').hostname;
    const [budgets, purpose]: [string[], string] = host.endsWith('helius-rpc.com')
      ? [['helius:n4'], `rpc ${(JSON.parse(String(init?.body)) as { method: string }).method}`]
      : host === 'api.jup.ag'
        ? String(input).includes('/swap/v2/build')
          ? [['jupiter:n4', 'jupiter-build:n4'], '/swap/v2/build']
          : [['jupiter:n4'], '/swap/v2/order (keyless)']
        : host.includes('publicnode')
            ? [['publicnode:n4'], `rpc ${(JSON.parse(String(init?.body)) as { method: string }).method}`]
            : [[], 'other'];
    const line = budgets.map((b) => `${b.split(':')[0]} ${spend(b)}`).join(', ') + `: ${purpose}`;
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

describe('route_v2 sales against 4mAeCB, now', () => {
  /** The product's own wiring, with every request counted against its budget; the browser-side clients over it. */
  async function world() {
    const owner = WALLETS.many;
    const env = parseServerEnv({ COINGECKO_API_KEY: 'not-used-here', HELIUS_API_KEY: process.env['HELIUS_API_KEY'], JUPITER_API_KEY: process.env['JUPITER_API_KEY'] });
    const deps = wireApi(env, (transport) => {
      const io = createServerIo(transport, () => undefined);
      return { ...io, fetch: counting(io.fetch) };
    }, clock, (line) => {
      if (line.event === 'error') note(`  upstream: ${JSON.stringify(line)}`);
    });
    const { createApiRoutes } = await import('@server/api/routes');
    const routes = createApiRoutes(deps);
    const sameOrigin = (init?: RequestInit) => ({ ...init, headers: { 'sec-fetch-site': 'same-origin', ...(init?.method === 'POST' ? { 'content-type': 'application/json' } : {}) } });
    const rpc = createRpcCall({ fetch: (_url, init) => routes.rpc(new Request('https://app.test/api/rpc', sameOrigin(init))), origin: '' });
    const build = createRpcCall({ fetch: (_url, init) => routes.build(new Request('https://app.test/api/jup/build', sameOrigin(init))), path: '/api/jup/build' });
    const enrichment = createEnrichment({ fetch: (input, init) => (String(input).startsWith('/api/cg/sol-price') ? routes.solPrice(new Request(`https://app.test${String(input)}`, sameOrigin(init))) : routes.tokens(new Request(`https://app.test${String(input)}`, sameOrigin(init)))), clock, sleep, random: Math.random });
    const order = createJupiterOrderClient({ io: { fetch: counting((input, init) => fetch(input, init)), clock, sleep, random: Math.random, log: () => undefined } });
    const node = createPublicNodeClient({ io: { fetch: counting((input, init) => fetch(input, init)), clock, sleep, random: Math.random, log: () => undefined } });
    const { reading } = await readRecorded('many');
    return { owner, routes, rpc, build, enrichment, order, node, reading };
  }

  /** A sale reviewed up to the wallet's request, which declines. `pick` gives the amount (and its row quote) from the holding and its quote. */
  async function saleUpToWallet(label: string, mint: Mint, pick: (holding: ReturnType<typeof classify>['holdings'][number], wholeRaw: bigint) => { amount: bigint; rowQuote: { amount: bigint; outLamports: bigint } | null; offeredPart: boolean } | null) {
    note(`--- ${label} ${new Date().toISOString()}`);
    const { owner, rpc, build: realBuild, order, node, reading } = await world();
    // The second attempt of the check is made to fail here, before any request, so that the budget holds: what the first one finds is
    // then in the result's causes.
    let builds = 0;
    const build: typeof realBuild = (body) => (++builds > 1 ? Promise.reject(new ReadError('network')) : realBuild(body));

    const recorded = reading.accounts.filter((a) => a.mint === mint && a.amount !== null && a.amount > 0n);
    const market = UNCHECKED; // CoinGecko's reading is not what is being checked here
    const wholeRaw = recorded.reduce((n, a) => n + (a.amount ?? 0n), 0n);
    const scheduler = createQuoteScheduler({ order: order.order, clock, sleep });
    const { results } = await scheduler.run({ jobs: [{ mint: mint as never, amount: baseUnits(wholeRaw), extensions: recorded[0]!.mintExtensions }], skipped: new Map() }, { fresh: true });
    const quote = results.get(mint);
    note(`${label} quote of the whole (${wholeRaw} raw): ${JSON.stringify(quote, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))}`);
    const holding = classify(reading.accounts, new Map([[mint, market]]), new Map([[mint, quote!]])).holdings.find((h) => h.mint === mint)!;
    const chosen = pick(holding, wholeRaw);
    note(`${label} sells: ${chosen ? `${chosen.amount} of ${wholeRaw} raw${chosen.rowQuote ? `, row quote ${chosen.rowQuote.outLamports} lamports` : ''}` : 'nothing today'}`);
    if (!chosen) return null;

    let requested: readonly SignRequest[] = [];
    const wallet = walletDouble({ addresses: [owner], sign: (inputs) => ((requested = inputs), Promise.reject(Object.assign(new Error('User rejected the request.'), { code: 4001 }))) });
    const session = createWalletSession(registryDouble([wallet.wallet]).registry);
    await session.connect('Phantom', owner);
    const executor = createExecutor({ rpc, send: async () => Promise.reject(new Error('nothing may be sent')), storage: memory(), session, clock, sleep, random: Math.random, pause: yieldToBrowser });
    const controller = createSaleController({ rpc, build, order: order.order, node, wallet: (o) => readWallet(o, { rpc, clock }), solPrice: () => Promise.resolve(null), executor, session, clock });
    const viewed = { address: owner, ownerKind: 'wallet' as const };
    const result = await controller.review(viewed, { holding: valueHolding(holding, market), amount: chosen.amount, rowQuote: chosen.rowQuote, offeredPart: chosen.offeredPart });
    if (result.kind !== 'review') {
      note(`${label} review: ${result.kind}: ${result.explanation}; causes ${JSON.stringify('causes' in result ? result.causes : null)}`);
      note(`totals: ${JSON.stringify(callCounts())}`);
      throw new Error(result.explanation);
    }
    const { review } = result;
    note(`${label} review: policy and delta check passed; sells ${review.amount} of the account (remainder ${review.remainder}); expected ${review.expectedLamports} lamports, minimum ${review.minimumLamports}, slippage ${review.slippageBps} bps, fee ${JSON.stringify(review, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)).match(/"(?:fee|networkFee)[A-Za-z]*":"?[0-9]+/g)?.join(' ') ?? 'n/a'}`);
    for (const line of review.lines) note(`${label} line: ${line}`);

    const outcome = await controller.confirm(viewed, review, { impact: true, moved: true });
    note(`${label} confirm: ${outcome.kind}: ${outcome.explanation}`);
    const bytes = requested[0]?.transaction;
    if (bytes) {
      // The table read that would resolve the lookups is skipped (Helius budget): what the wallet was asked is read from the bytes.
      const tx = decodeTransaction(bytes);
      const jupiter = tx.instructions.filter((i) => i.programId === PROGRAM_IDS.jupiterV6);
      note(`${label} wallet asked: ${bytes.length} bytes, ${tx.instructions.length} instructions in the message, ${tx.lookupReferences.length} lookup tables; fee ${feeLamportsOf(tx)}; Jupiter instruction ${jupiter.map((i) => Buffer.from(i.data.subarray(0, 8)).toString('hex')).join(',')}`);
    }
    note(`totals: ${JSON.stringify(callCounts())}`);
    expect([outcome.kind, wallet.calls.length]).toEqual(['not-signed', 1]);
    return outcome;
  }

  it('the partial sale of EPCT (route_v2 last time) up to the wallet’s request, which declines', async () => {
    const done = await saleUpToWallet('EPCT part', EPCT, (holding) => {
      const offer = partSaleOffer(holding);
      return offer && { amount: offer.amount, rowQuote: offer.rowQuote, offeredPart: true };
    });
    expect(done).not.toBeNull();
  }, 240_000);

  it('an ordinary liquid sale of the whole of CLOUD, through whichever route Jupiter picks, up to the wallet’s request', async () => {
    const done = await saleUpToWallet('CLOUD whole', CLOUD, (_holding, wholeRaw) => ({ amount: wholeRaw, rowQuote: null, offeredPart: false }));
    expect(done).not.toBeNull();
  }, 240_000);
});
