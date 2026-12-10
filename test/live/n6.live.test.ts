// Task n6 live (test:live): the first real runs of the product's own close, burn and sale paths on the seeded test wallet, signed by the
// test-only signer (test/live/test-wallet-signer.ts) and sent through the product's own relay. Every product check applies unchanged.
// Stages are run one at a time, by name, and each stops at the first unexpected result:
//   node --env-file=/root/long-tail/.env ./node_modules/vitest/vitest.mjs run --config vitest.live.config.mts n6 -t "stage plan"
//   ... -t "stage close" | "stage burn" | "stage sale" | "stage read"
// Requests are counted against budgets and written down, never a URL or a key. Notes: .raw-capture/n6-notes.txt.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { createCloseController } from '@client/action-controller';
import { createRpcCall, readWallet } from '@client/account-reader';
import { createBurnController } from '@client/burn-controller';
import { createEnrichment } from '@client/enrichment';
import { createExecutor } from '@client/executor';
import { createJupiterOrderClient } from '@client/jupiter-order';
import { createMarketRecords } from '@client/market-record';
import { createPublicNodeClient } from '@client/publicnode';
import { createQuoteScheduler } from '@client/quote-scheduler';
import { createSaleController } from '@client/sale-controller';
import { createWalletSession } from '@client/wallet/session';
import { yieldToBrowser } from '@client/yield-to-browser';
import type { Mint } from '@core/address';
import { PROGRAM_IDS } from '@core/constants';
import { classify } from '@core/classify';
import { analyzeAccount } from '@core/closability';
import { holdingsOf, valueHolding } from '@core/market';
import { planQuotes } from '@core/sellable';
import { decodeTransaction } from '@core/solana';
import { createApiRoutes } from '@server/api/routes';
import { wireApi } from '@server/api/server-routes';
import { parseServerEnv } from '@server/env';
import { createServerIo } from '@server/io';

import { callCounts, spend } from '../../scripts/lib/fixture-io.mjs';
import { memory } from '../support/execution-world';
import { registryDouble, walletDouble } from '../support/wallet-double';
import { loadTestWalletSigner, TEST_WALLET as OWNER } from './test-wallet-signer';

const DIR = new URL('../../.raw-capture/n6/', import.meta.url);
mkdirSync(DIR, { recursive: true });
const SELECTION = new URL('selection.json', DIR);
const note = (line: string) => appendFileSync(new URL('../../.raw-capture/n6-notes.txt', import.meta.url), `${line}\n`);
const clock = { now: () => Date.now() };
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const short = (value: string) => `${value.slice(0, 4)}…${value.slice(-4)}`;
const json = (value: unknown) => JSON.stringify(value, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v));

// The mints of the seeded wallet (planning/R19_SEED_RECORD.md) and the real tokens bought for it.
const FEE_TOKEN = 'BVhTCdbM49bkpy4xGA4vwDVaLpTWrcUZkSrRoZUF66ia'; // DEMO-DEAD-3, Token-2022 with a transfer fee
const CLOSE_MINTS = [
  'GByZv4eGJoTxEYNFbpv1cWNUXY2dg4qLUTGzgWnDHDTj', // DEMO-DEAD-6, Token
  'AgFbkGzPq4CpjeyLcMuUBaJ7NwdcDQWd3bzAnCWShKYC', // DEMO-DEAD-1, Token-2022
];
const SELLABLE: Record<string, string> = { BONK: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', GRAPE: '8upjSpvjcdpuzhAbp7WRoa8HMDvjcE9zzuqQ1VGLRtyA' };
const ROUTE_NAMES: Record<string, string> = { bb64facc31c4af14: 'route_v2', d19853937cfed8e9: 'shared_accounts_route_v2' };

/** Spends a request against its budget by who it goes to, writes down what it was for, and sends it. Never a URL or a key. */
function counting(real: (input: string | URL, init?: RequestInit) => Promise<Response>) {
  return async (input: string | URL, init?: RequestInit) => {
    const host = new URL(String(input), 'https://app.test').hostname;
    const url = String(input);
    const rpcMethod = () => (JSON.parse(String(init?.body)) as { method: string }).method;
    const [budgets, purpose]: [string[], string] = host.endsWith('helius-rpc.com')
      ? [['helius:n6'], `rpc ${rpcMethod()}`]
      : host === 'api.jup.ag'
        ? url.includes('/swap/v2/build')
          ? [['jupiter:n6', 'jupiter-build:n6'], '/swap/v2/build']
          : [['jupiter:n6'], 'order (keyless)']
        : host.endsWith('coingecko.com')
          ? [['coingecko:n6'], new URL(url).pathname.split('/').slice(-2).join('/')]
          : host.includes('publicnode')
            ? [['publicnode:n6'], `rpc ${rpcMethod()}`]
            : [[], 'other'];
    const line = budgets.length > 0 ? budgets.map((b) => `${b.split(':')[0]} ${spend(b)}`).join(', ') + `: ${purpose}` : `other: ${purpose}`;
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

async function world() {
  const env = parseServerEnv({ COINGECKO_API_KEY: process.env['COINGECKO_API_KEY'], HELIUS_API_KEY: process.env['HELIUS_API_KEY'], JUPITER_API_KEY: process.env['JUPITER_API_KEY'] });
  const deps = wireApi(env, (transport) => {
    const io = createServerIo(transport, () => undefined);
    return { ...io, fetch: counting(io.fetch) };
  }, clock, (line) => {
    if (line.event === 'error') note(`  upstream: ${JSON.stringify(line)}`);
  });
  const routes = createApiRoutes(deps);
  const same = (init?: RequestInit) => ({ ...init, headers: { 'sec-fetch-site': 'same-origin', ...(init?.method === 'POST' ? { 'content-type': 'application/json' } : {}) } });
  const call = (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const request = new Request(`https://app.test${url}`, same(init));
    if (url.startsWith('/api/cg/sol-price')) return routes.solPrice(request);
    if (url.startsWith('/api/cg/token-info')) return routes.tokenInfo(request);
    if (url.startsWith('/api/cg/token-pools')) return routes.tokenPools(request);
    if (url.startsWith('/api/cg/pool-ohlcv')) return routes.poolOhlcv(request);
    if (url.startsWith('/api/cg/listings')) return routes.listings(request);
    return routes.tokens(request);
  };
  const rpc = createRpcCall({ fetch: (_url, init) => routes.rpc(new Request('https://app.test/api/rpc', same(init))), origin: '' });
  const send = createRpcCall({ fetch: (_url, init) => routes.send(new Request('https://app.test/api/send', same(init))), path: '/api/send', origin: '' });
  const realBuild = createRpcCall({ fetch: (_url, init) => routes.build(new Request('https://app.test/api/jup/build', same(init))), path: '/api/jup/build', origin: '' });
  /** The build's answer is the product's own; here it is also read for which Jupiter instruction it carries. */
  const forms: string[] = [];
  const build: typeof realBuild = async (body) => {
    const answer = (await realBuild(body)) as { transaction?: string };
    if (typeof answer.transaction === 'string') {
      const tx = decodeTransaction(Uint8Array.from(Buffer.from(answer.transaction, 'base64')));
      const jupiter = tx.instructions.filter((i) => i.programId === PROGRAM_IDS.jupiterV6);
      const hex = jupiter.map((i) => Buffer.from(i.data.subarray(0, 8)).toString('hex'));
      forms.push(hex.map((h) => ROUTE_NAMES[h] ?? `unknown ${h}`).join(','));
      note(`  build carries: ${forms.at(-1)}`);
    }
    return answer;
  };
  const enrichment = createEnrichment({ fetch: call, clock, sleep, random: Math.random });
  const records = createMarketRecords({ fetch: call, clock, sleep, random: Math.random });
  const order = createJupiterOrderClient({ io: { fetch: counting((input, init) => fetch(input, init)), clock, sleep, random: Math.random, log: () => undefined } });
  const node = createPublicNodeClient({ io: { fetch: counting((input, init) => fetch(input, init)), clock, sleep, random: Math.random, log: () => undefined } });
  const scheduler = createQuoteScheduler({ order: order.order, clock, sleep });

  const sign = loadTestWalletSigner();
  const wallet = walletDouble({ addresses: [OWNER], sign: async (inputs) => inputs.map((i) => ({ signedTransaction: sign(i.transaction) })) });
  const session = createWalletSession(registryDouble([wallet.wallet]).registry);
  await session.connect('Phantom', OWNER);
  const base = { rpc, clock, session, sleep, random: Math.random, pause: yieldToBrowser };
  const executor = createExecutor({ ...base, storage: memory(), send });
  const viewed = { address: OWNER, ownerKind: 'wallet' as const };

  /** What the screen has: the wallet as read now, CoinGecko's readings, Jupiter's quotes, the classification. */
  async function screen() {
    const reading = await readWallet(OWNER, { rpc, clock });
    const held = reading.accounts.filter((a) => a.amount !== null && a.amount > 0n);
    const mints = [...new Set(held.flatMap((a) => (a.mint ? [a.mint] : [])))];
    const { readings } = await enrichment.read(mints);
    const valued = holdingsOf(reading.accounts).map((h) => valueHolding(h, readings.get(h.mint) ?? { marketData: 'unchecked' as never }));
    const { results: quotes } = await scheduler.run(planQuotes(valued));
    return { reading, held, readings, quotes, classified: classify(reading.accounts, readings, quotes) };
  }
  const burnController = (reading: () => ReturnType<typeof readWallet>) =>
    createBurnController({ wallet: async () => {
      const read = await reading(); // once: each call is a full wallet read (n7 found this harness reading twice)
      return { ...read, accounts: read.accounts.filter((a) => a.amount !== 0n) };
    }, market: async (list) => (await enrichment.read(list)).readings, quotes: scheduler, records: (mint) => records.record(mint, 'recent'), clock, executor, session, coingecko: () => ({ unavailable: false, keyEnded: false }) });
  const saleController = () => createSaleController({ rpc, build, order: order.order, node, wallet: (o) => readWallet(o, { rpc, clock }), solPrice: async () => enrichment.solPrice(), executor, session, clock });
  const closeController = () => createCloseController({ ...base, executor });
  const balance = async (): Promise<bigint> => BigInt(((await rpc({ method: 'getMultipleAccounts', addresses: [OWNER] })) as { value: ({ lamports: string } | null)[] }).value[0]?.lamports ?? '0');
  return { rpc, screen, burnController, saleController, closeController, executor, viewed, forms, wallet, balance, enrichment };
}

const totals = () => note(`totals: ${json(Object.fromEntries(Object.entries(callCounts() as Record<string, number>).filter(([k]) => k.endsWith(':n6'))))}`);

describe('n6: the first real runs on the seeded test wallet', () => {
  it('stage plan: what the runs would be and cost, nothing sent', async () => {
    note(`--- plan ${new Date().toISOString()}`);
    const w = await world();
    const before = await w.balance();
    note(`balance ${before}`);
    const s = await w.screen();

    // Close: five empty accounts, one of them the withheld-fee one (it needs the token's fees released first).
    const empties = classify(s.reading.accounts, new Map(), new Map()).empty.filter((a) => analyzeAccount(a).closability.kind === 'close');
    const pick = (mint: string, n: number) => empties.filter((a) => a.mint === mint).slice(0, n);
    const chosen = [...pick(FEE_TOKEN, 1), ...pick(CLOSE_MINTS[0]!, 2), ...pick(CLOSE_MINTS[1]!, 2)];
    for (const a of empties) note(`empty ${short(a.address)} ${short(a.mint ?? '')} ${a.program} lamports ${a.lamports} closability ${json(analyzeAccount(a).closability)}${chosen.includes(a) ? '  <- chosen' : ''}`);
    const offer = await w.closeController().prepare(w.viewed, { only: chosen.map((a) => a.address) });
    if (offer.kind !== 'offer') throw new Error(`close: ${offer.kind}: ${offer.explanation}`);
    const r = offer.review;
    note(`close plan: ${r.accounts.length} accounts in ${r.transactions} transactions, ${r.walletRequests} requests; rent ${r.rentLamports}, fee ${r.feeLamports} (at most ${r.maxFeeLamports}), net ${r.netLamports}`);
    for (const line of r.lines) note(`  close line: ${line}`);

    // Burn: the fee token, through the gate; the review only, nothing confirmed.
    const burn = w.burnController(() => readWallet(OWNER, { rpc: w.rpc, clock }));
    burn.open(w.viewed, { accounts: s.held, readings: s.readings, quotes: s.quotes });
    await burn.check([FEE_TOKEN as Mint]);
    const row = burn.getState().rows.find((x) => x.mint === FEE_TOKEN);
    note(`burn gate ${short(FEE_TOKEN)}: ${row?.state}: ${row?.text}`);
    burn.tick(FEE_TOKEN as Mint, true);
    const burnReview = await burn.review();
    if (burnReview.kind !== 'review') throw new Error(`burn: ${burnReview.explanation}`);
    for (const item of burnReview.review.items) note(`burn would destroy ${item.amount} of ${short(item.mint)}; rent ${item.rentLamports}; type "${item.required?.text}"`);
    note(`burn plan: rent ${burnReview.review.rentLamports}; fee ceiling ${burnReview.review.maxFeeLamports}`);
    for (const line of burnReview.review.lines) note(`  burn line: ${line}`);

    // Sale: each candidate's review, so that the route form each is built as is seen (Jupiter's choice changes from call to call).
    const sales: Record<string, { form: string; expected: string; minimum: string }> = {};
    for (const [symbol, mint] of Object.entries(SELLABLE)) {
      const h = s.classified.holdings.find((x) => x.mint === mint);
      const q = s.quotes.get(mint as Mint);
      if (!h || q?.kind !== 'ok') {
        note(`sale ${symbol}: not sellable now (${q?.kind})`);
        continue;
      }
      const result = await w.saleController().review(w.viewed, { holding: valueHolding(h, s.readings.get(mint)!), amount: h.raw, rowQuote: { amount: h.raw, outLamports: q.sellable }, offeredPart: false });
      const form = w.forms.at(-1) ?? 'no build';
      if (result.kind !== 'review') {
        note(`sale ${symbol}: ${result.kind}: ${result.explanation}`);
        continue;
      }
      const v = result.review;
      sales[symbol] = { form, expected: v.expectedLamports.toString(), minimum: v.minimumLamports.toString() };
      note(`sale ${symbol}: built as ${form}; sells ${v.amount}; expected ${v.expectedLamports}, minimum ${v.minimumLamports}, fee ${json(v).match(/"feeLamports":"\d+"/)?.[0]}; impact confirm ${v.confirmImpact ?? 'none'}; price-moved confirm ${v.confirmMoved ?? 'none'}`);
      for (const line of v.lines) note(`  sale line: ${line}`);
    }
    writeFileSync(SELECTION, json({ close: chosen.map((a) => a.address), sales, before: before.toString() }));
    totals();
    expect(chosen).toHaveLength(5);
  }, 600_000);

  it('stage close: the chosen empty accounts, through the close controller', async () => {
    note(`--- close ${new Date().toISOString()}`);
    const selection = JSON.parse(readFileSync(SELECTION, 'utf8')) as { close: string[] };
    const w = await world();
    const before = await w.balance();
    const offer = await w.closeController().prepare(w.viewed, { only: selection.close });
    if (offer.kind !== 'offer') throw new Error(`close: ${offer.kind}: ${offer.explanation}`);
    expect(new Set(offer.review.accounts)).toEqual(new Set(selection.close));
    note(`close review: ${offer.review.accounts.length} accounts, rent ${offer.review.rentLamports}, fee ${offer.review.feeLamports}, net ${offer.review.netLamports}`);
    const controller = w.closeController();
    const again = await controller.prepare(w.viewed, { only: selection.close });
    if (again.kind !== 'offer') throw new Error(again.explanation);
    const result = await controller.confirm(again.review);
    note(`close result: ${result.kind}: ${result.explanation}`);
    for (const t of result.run?.transactions ?? []) note(`  transaction ${t.signature}: ${t.outcome}`);
    note(`receipt: ${json(result.receipt)}`);
    const after = await w.balance();
    note(`balance ${before} -> ${after} (${after - before})`);
    totals();
    expect(result.kind).toBe('done');
  }, 600_000);

  it('stage burn: the fee token, through the gate, the consent stamp and the typed confirmation', async () => {
    note(`--- burn ${new Date().toISOString()}`);
    const w = await world();
    const before = await w.balance();
    const s = await w.screen();
    const burn = w.burnController(() => readWallet(OWNER, { rpc: w.rpc, clock }));
    burn.open(w.viewed, { accounts: s.held, readings: s.readings, quotes: s.quotes });
    await burn.check([FEE_TOKEN as Mint]);
    const row = burn.getState().rows.find((x) => x.mint === FEE_TOKEN);
    note(`gate: ${row?.state}: ${row?.text}`);
    expect(row?.state).toBe('offered');
    burn.tick(FEE_TOKEN as Mint, true);
    const reviewed = await burn.review();
    if (reviewed.kind !== 'review') throw new Error(`burn: ${reviewed.explanation}`);
    const { review } = reviewed;
    expect(review.items.map((i) => i.mint)).toEqual([FEE_TOKEN]);
    note(`burn review: ${review.items.map((i) => `${i.amount} of ${short(i.mint)}`).join(', ')}; rent ${review.rentLamports}; fee ceiling ${review.maxFeeLamports}; close first ${review.closeFirst?.accounts.length ?? 0}`);
    for (const line of review.lines) note(`  line: ${line}`);
    // The test types the text the screen asked for, exactly.
    const typed = new Map(review.items.flatMap((i) => (i.required ? [[i.mint, i.required.text] as const] : [])));
    note(`typed: ${json([...typed.values()])}`);
    const result = await burn.confirm(review, typed);
    note(`burn result: ${result.kind}: ${result.explanation}; burned ${json(result.burned)}; kept ${json(result.kept)}`);
    note(`receipt: ${json(result.receipt)}`);
    const after = await w.balance();
    note(`balance ${before} -> ${after} (${after - before})`);
    totals();
    expect(result.kind).toBe('done');
  }, 600_000);

  it('stage sale: the chosen token, through the full sale path', async () => {
    note(`--- sale ${new Date().toISOString()}`);
    const symbol = process.env['NW_SELL'] ?? 'BONK';
    const mint = SELLABLE[symbol]!;
    const w = await world();
    const before = await w.balance();
    const s = await w.screen();
    const h = s.classified.holdings.find((x) => x.mint === mint)!;
    const q = s.quotes.get(mint as Mint);
    if (q?.kind !== 'ok') throw new Error(`${symbol} is not quotable now: ${q?.kind}`);
    const controller = w.saleController();
    // Jupiter picks the route per call: the review is asked again (a fresh build each) until it is route_v2, at most three times.
    let review = null as Awaited<ReturnType<typeof controller.review>> | null;
    for (let tries = 1; tries <= 3; tries += 1) {
      review = await controller.review(w.viewed, { holding: valueHolding(h, s.readings.get(mint)!), amount: h.raw, rowQuote: { amount: h.raw, outLamports: q.sellable }, offeredPart: false });
      note(`review ${tries}: ${review.kind === 'review' ? `built as ${w.forms.at(-1)}` : `${review.kind}: ${review.explanation}`}`);
      if (review.kind !== 'review' || w.forms.at(-1) === 'route_v2') break;
    }
    if (!review || review.kind !== 'review') throw new Error(`sale: ${review?.kind}: ${review?.explanation}`);
    const v = review.review;
    note(`sale review (${w.forms.at(-1)}): sells ${v.amount} ${symbol}; expected ${v.expectedLamports}, minimum ${v.minimumLamports}, slippage ${v.slippageBps} bps; impact ${v.priceLoss ?? 'unmeasured'}; second confirmations: impact ${v.confirmImpact ?? 'none'}, moved ${v.confirmMoved ?? 'none'}`);
    for (const line of v.lines) note(`  line: ${line}`);
    const result = await controller.confirm(w.viewed, v, { impact: v.confirmImpact !== null, moved: v.confirmMoved !== null });
    note(`sale result: ${result.kind}: ${result.explanation}`);
    note(`receipt: ${json(result.kind === 'sold' ? result.receipt : null)}`);
    const after = await w.balance();
    note(`balance ${before} -> ${after} (${after - before}); form sent: ${w.forms.at(-1)}; minimum ${v.minimumLamports}`);
    totals();
    expect(result.kind).toBe('sold');
  }, 600_000);

  it('stage read: the wallet again, read-only', async () => {
    note(`--- read ${new Date().toISOString()}`);
    const w = await world();
    const s = await w.screen();
    note(`${s.reading.accounts.length} token accounts, ${s.held.length} with a balance; balance ${await w.balance()}`);
    for (const h of s.classified.holdings) note(`holding ${short(h.mint)} ${h.reading.marketData === 'read' ? h.reading.token.symbol : 'unlisted'}: ${h.status}; raw ${h.raw}`);
    note(`empty ${s.classified.empty.length}; blocked ${s.classified.blocked.length}`);
    totals();
    expect(existsSync(SELECTION)).toBe(true);
  }, 600_000);
});
