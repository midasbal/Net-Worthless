// Candidates C and 5a live (test:live): (5a) the one delegated account 4mAeCB had when recorded, read now; (C) a partial sale of 4mAeCB's
// EPCT holding, offered from Jupiter's own part quote, reviewed through the product's sale controller: a fresh account read, a keyless
// quote of the part, the server's /api/jup/build (with its simulation: sigVerify off, blockhash replaced), the browser's check through
// PublicNode, then up to the wallet's request, which declines. Nothing is signed or sent. Requests are counted and written down, never
// a URL or a key. Notes: .raw-capture/n3-notes.txt. Needs HELIUS_API_KEY, COINGECKO_API_KEY and JUPITER_API_KEY (for /build only).
//   node --env-file=/root/long-tail/.env ./node_modules/vitest/vitest.mjs run --config vitest.live.config.mts n3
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
import { WRAPPED_SOL_MINT } from '@core/constants';
import { classify } from '@core/classify';
import { CLOSE_TEXT } from '@core/copy/actions';
import { evidenceFor } from '@core/evidence';
import { UNCHECKED, valueHolding } from '@core/market';
import { baseUnits } from '@core/money';
import { partSaleOffer } from '@core/part-sale';
import { classifyTokenAccount } from '@core/wallet-reading';
import { decodeMintData, decodeTransaction, feeLamportsOf } from '@core/solana';
import { wireApi } from '@server/api/server-routes';
import { parseServerEnv } from '@server/env';
import { createServerIo } from '@server/io';

import { callCounts, spend } from '../../scripts/lib/fixture-io.mjs';
import { memory } from '../support/execution-world';
import { readRecorded, WALLETS } from '../support/reader';
import { registryDouble, walletDouble, type SignRequest } from '../support/wallet-double';

const note = (line: string) => appendFileSync(new URL('../../.raw-capture/n3-notes.txt', import.meta.url), `${line}\n`);
const clock = { now: () => Date.now() };
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const EPCT = 'CvB1ztJvpYQPvdPBePtRzjL4aQidjydtUz61NWgcgQtP' as Mint;
const HBB = 'HBB111SCo9jkCejsZfz8Ec8nH7T6THF8KEKSnvwT6XK6';

/** Spends a request against its budgets by who it goes to, writes down what it was for, and sends it. Never a URL or a key. */
function counting(real: (input: string | URL, init?: RequestInit) => Promise<Response>) {
  return async (input: string | URL, init?: RequestInit) => {
    const host = new URL(String(input), 'https://app.test').hostname;
    const [budgets, purpose]: [string[], string] = host.endsWith('helius-rpc.com')
      ? [['helius:n3'], `rpc ${(JSON.parse(String(init?.body)) as { method: string }).method}`]
      : host === 'api.jup.ag'
        ? String(input).includes('/swap/v2/build')
          ? [['jupiter:n3', 'jupiter-build:n3'], '/swap/v2/build']
          : [['jupiter:n3'], '/swap/v2/order (keyless)']
        : host.endsWith('coingecko.com')
          ? [['coingecko:n3'], new URL(String(input)).pathname.split('/').slice(-1)[0] ?? 'coingecko']
          : host.includes('publicnode')
            ? [['publicnode:n3'], `rpc ${(JSON.parse(String(init?.body)) as { method: string }).method}`]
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

describe('candidates C and 5a against 4mAeCB, now', () => {
  /** The product's own wiring, with every request counted against its budget; the browser-side clients over it. */
  async function world() {
    const owner = WALLETS.many;
    const env = parseServerEnv({ COINGECKO_API_KEY: process.env['COINGECKO_API_KEY'], HELIUS_API_KEY: process.env['HELIUS_API_KEY'], JUPITER_API_KEY: process.env['JUPITER_API_KEY'] });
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

  it('5a: the delegated account, read now, and what the warning says', async () => {
    note(`--- 5a ${new Date().toISOString()}`);
    const { owner, rpc, reading } = await world();

    // ---- 5a: the one account that had an approval when recorded, as it is now ----------------------------------------------
    const recordedDelegated = reading.accounts.find((a) => a.mint === HBB && a.delegate !== null)!;
    note(`5a recorded: account ${recordedDelegated.address.slice(0, 6)}..., balance ${recordedDelegated.amount}, delegate ${recordedDelegated.delegate?.slice(0, 6)}..., approved ${recordedDelegated.delegatedAmount}`);
    const rows = (await rpc({ method: 'getMultipleAccounts', addresses: [recordedDelegated.address, HBB] })) as { value: ({ owner: string; lamports: string; data: [string, string] } | null)[] };
    const [accountRow, mintRow] = rows.value;
    if (accountRow && mintRow) {
      const chain = (row: NonNullable<typeof accountRow>) => ({ owner: row.owner, lamports: BigInt(row.lamports), data: Uint8Array.from(Buffer.from(row.data[0], 'base64')) });
      const program = recordedDelegated.program;
      const mintData = decodeMintData(chain(mintRow).data, program === 'token' ? 'token' : 'token-2022');
      const live = classifyTokenAccount({ pubkey: recordedDelegated.address, program, chain: { pubkey: recordedDelegated.address, ...chain(accountRow) }, wallet: owner, mintRead: () => (mintData.ok ? { ok: true, mint: mintData.value } : { ok: false, reason: 'missing' }), nowMs: Date.now() as never });
      note(`5a live: balance ${live.amount}, delegate ${live.delegate?.slice(0, 6) ?? 'none'}${live.delegate ? '...' : ''}, approved ${live.delegatedAmount}`);
      const asHolding = classify([{ ...live, amount: live.amount && live.amount > 0n ? live.amount : baseUnits(1n) }], new Map(), new Map()).holdings[0];
      const approvals = live.delegate !== null && live.delegatedAmount !== null && live.delegatedAmount > 0n ? 1 : 0;
      note(`5a warning: on a holding row: ${live.amount && live.amount > 0n ? (asHolding ? evidenceFor({ holding: asHolding, solUsd: null, info: undefined, nowMs: Date.now() }).risk.map((f) => f.text).join(' | ') || 'none' : 'none') : 'none (the account is empty: no row to carry it)'}`);
      note(`5a warning: in the close review: ${approvals > 0 ? CLOSE_TEXT.approval(approvals) : 'none (no approval now)'}`);
    } else note('5a live: the account is gone');
  }, 120_000);

  it('C: a partial sale of EPCT up to the wallet’s request, which declines', async () => {
    note(`--- C ${new Date().toISOString()}`);
    const { owner, rpc, build: realBuild, order, node, reading } = await world();
    // The second attempt of the check is made to fail here, before any request, so that the budget holds: what the first one finds is
    // then in the result's causes.
    let builds = 0;
    const build: typeof realBuild = (body) => (++builds > 1 ? Promise.reject(new ReadError('network')) : realBuild(body));

    // ---- C: a partial sale of EPCT ----------------------------------------------------------------------------------------
    const recorded = reading.accounts.filter((a) => a.mint === EPCT && a.amount !== null && a.amount > 0n);
    const market = UNCHECKED; // CoinGecko's reading is not what is being checked here, and its budget is spent
    const wholeRaw = recorded.reduce((n, a) => n + (a.amount ?? 0n), 0n);
    const scheduler = createQuoteScheduler({ order: order.order, clock, sleep });
    const { results } = await scheduler.run({ jobs: [{ mint: EPCT as never, amount: baseUnits(wholeRaw), extensions: recorded[0]!.mintExtensions }], skipped: new Map() }, { fresh: true });
    const quote = results.get(EPCT);
    note(`C quote of the whole (${wholeRaw} raw): ${JSON.stringify(quote, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))}`);
    const holding = classify(reading.accounts, new Map([[EPCT, market]]), new Map([[EPCT, quote!]])).holdings.find((h) => h.mint === EPCT)!;
    const offer = partSaleOffer(holding);
    note(`C offer: ${offer ? `amount ${offer.amount} of ${wholeRaw}, row quote ${offer.rowQuote.outLamports} lamports` : 'none'}`);
    if (!offer) {
      note('C stopped: no offer today (the holding sells whole, is refused, or is gone)');
      return;
    }

    let requested: readonly SignRequest[] = [];
    const wallet = walletDouble({ addresses: [owner], sign: (inputs) => ((requested = inputs), Promise.reject(Object.assign(new Error('User rejected the request.'), { code: 4001 }))) });
    const session = createWalletSession(registryDouble([wallet.wallet]).registry);
    await session.connect('Phantom', owner);
    const executor = createExecutor({ rpc, send: async () => Promise.reject(new Error('nothing may be sent')), storage: memory(), session, clock, sleep, random: Math.random, pause: yieldToBrowser });
    const controller = createSaleController({ rpc, build, order: order.order, node, wallet: (o) => readWallet(o, { rpc, clock }), solPrice: () => Promise.resolve(null), executor, session, clock });
    const viewed = { address: owner, ownerKind: 'wallet' as const };
    const result = await controller.review(viewed, { holding: valueHolding(holding, market), amount: offer.amount, rowQuote: offer.rowQuote, offeredPart: true });
    if (result.kind !== 'review') {
      note(`C review: ${result.kind}: ${result.explanation}; causes ${JSON.stringify('causes' in result ? result.causes : null)}`);
      note(`totals: ${JSON.stringify(callCounts())}`);
      throw new Error(result.explanation);
    }
    const { review } = result;
    note(`C review: sells ${review.amount} of the account (remainder ${review.remainder}); expected ${review.expectedLamports} lamports, minimum ${review.minimumLamports}, slippage ${review.slippageBps} bps, fee ${review.feeLamports} lamports; price loss ${review.priceLoss?.toFixed(4) ?? 'unknown'}; second confirmations: impact ${review.confirmImpact !== null}, moved ${review.confirmMoved !== null}`);
    for (const line of review.lines) note(`C line: ${line}`);

    const outcome = await controller.confirm(viewed, review, { impact: true, moved: true });
    note(`C confirm: ${outcome.kind}: ${outcome.explanation}`);
    const bytes = requested[0]?.transaction;
    if (bytes) {
      // The table read that would resolve the lookups is skipped (Helius budget): what the wallet was asked is read from the bytes.
      const tx = decodeTransaction(bytes);
      note(`C wallet asked: ${bytes.length} bytes, ${tx.instructions.length} instructions in the message, ${decodeTransaction(bytes).lookupReferences.length} lookup tables; fee ${feeLamportsOf(tx)}`);
    }
    note(`totals: ${JSON.stringify(callCounts())}`);
    expect([outcome.kind, wallet.calls.length]).toEqual(['not-signed', 1]);
    void WRAPPED_SOL_MINT;
  }, 240_000);
});
