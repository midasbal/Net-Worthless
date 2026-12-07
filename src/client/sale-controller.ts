// R4.3: sell one token (SPEC 4.6; planning/R43_DESIGN.md). Headless. Every review is made from fresh answers: the account from the
// chain, a quote asked of Jupiter now, a transaction built by our server and then checked here as if the server were not trusted.
// What the screen shows is read from the checked bytes, and `confirm` signs those bytes or makes a new review: never anything else.
// One sale at a time (the executor's lock). Nothing but the sale is in the transaction.
import * as z from 'zod/mini';

import type { Mint } from '@core/address';
import { analyzeAccount } from '@core/closability';
import { RENT_SYSVAR, SALE, SLIPPAGE_BPS, THRESHOLDS, WRAPPED_SOL_MINT } from '@core/constants';
import { RUN_TEXT } from '@core/copy/run';
import { SALE_TEXT } from '@core/copy/sale';
import { covers, walletRentMinimum } from '@core/funding';
import type { Clock } from '@core/io';
import type { ValuedHolding } from '@core/market';
import { div, formatDecimal, formatUsd, fromBaseUnits, fromInteger, mul, tryParseU64, type Decimal } from '@core/money';
import { lostToImpact, needsImpactConfirmation, priceLoss } from '@core/price-impact';
import type { Receipt } from '@core/receipt';
import {
  accountStateFromRaw,
  associatedTokenAddress,
  base58Of32Bytes,
  BASE_FEE_LAMPORTS_PER_SIGNATURE,
  clientTerms,
  decodeMintData,
  feeLamportsOf,
  fromBase64,
  minimumReceivedFor,
  routeArgumentsOf,
  tokenProgramOf,
  type SaleTerms,
  type Verdict,
} from '@core/solana';
import { isUpstreamError } from '@core/upstream-error';
import { classifyTokenAccount, type MintRead } from '@core/wallet-reading';

import { ReadError, type RpcCall } from './account-reader';
import type { SolPrice } from './enrichment';
import type { Executor, Job } from './executor';
import type { JupiterOrderClient, OrderOutcome } from './jupiter-order';
import { readRows, type Rows } from './plan-check';
import type { PublicNodeClient } from './publicnode';
import { checkSaleTwice, inspectSale, SaleRefused, type InspectedSale } from './sale-check';
import type { Permission, ViewedWallet, WalletSession } from './wallet/session';

export interface SaleControllerDeps {
  /** Our own `/api/rpc`. */
  readonly rpc: RpcCall;
  /** Our own `/api/jup/build`. */
  readonly build: RpcCall;
  /** Jupiter's keyless quote, asked directly: never a cached answer (`createJupiterOrderClient(...).order`). */
  readonly order: JupiterOrderClient['order'];
  /** The independent RPC the check reads and simulates through. */
  readonly node: PublicNodeClient;
  /** CoinGecko's SOL price, for the figure in dollars. */
  readonly solPrice: () => Promise<SolPrice | null>;
  readonly executor: Pick<Executor, 'submit' | 'maySell' | 'receipt'>;
  readonly session: Pick<WalletSession, 'mayAct'>;
  readonly clock: Clock;
}

export interface SaleRequest {
  /** The row being sold, with CoinGecko's value of it. */
  readonly holding: ValuedHolding;
  /** Raw units; the whole balance of the account when absent. */
  readonly amount?: bigint;
  readonly slippageBps?: (typeof SLIPPAGE_BPS.options)[number];
  /** The quote the row showed, and the amount it was for: what "price moved" is measured against. */
  readonly rowQuote?: { readonly amount: bigint; readonly outLamports: bigint } | null;
}

export interface SaleReview {
  readonly owner: string;
  readonly mint: Mint;
  readonly account: string;
  readonly amount: bigint;
  /** The sale takes everything the account holds. */
  readonly emptiesAccount: boolean;
  /** From the route instruction of the checked transaction. */
  readonly expectedLamports: bigint;
  readonly minimumLamports: bigint;
  readonly slippageBps: number;
  readonly feeLamports: bigint;
  /** The share lost to price impact; null when it could not be measured. */
  readonly priceLoss: Decimal | null;
  /** The sentence of the second confirmation the price impact calls for; null when none is. */
  readonly confirmImpact: string | null;
  /** The sentence of the second click a moved price calls for; null when it has not. */
  readonly confirmMoved: string | null;
  readonly quotedAt: number;
  readonly permission: Permission;
  readonly lines: readonly string[];
}

export type SaleReviewResult =
  | { readonly kind: 'review'; readonly review: SaleReview }
  /** `not-offered`: this holding cannot be sold here. `not-sold`: it may be, but nothing was built that may be signed. */
  | { readonly kind: 'not-offered' | 'not-sold'; readonly explanation: string };

export type SaleResult =
  | { readonly kind: 'review-again'; readonly explanation: string; readonly review: SaleReview }
  | {
      /** `unknown`: sent, and not known to have landed. */
      readonly kind: 'sold' | 'failed' | 'unknown' | 'not-signed';
      readonly explanation: string;
      /** SOL the route paid and tokens that left, from the chain's record; null until it can be read. */
      readonly receivedLamports: bigint | null;
      readonly soldAmount: bigint | null;
      readonly lines: readonly string[];
      readonly receipt: Receipt | null;
    };

const builtAnswer = z.object({
  transaction: z.string(),
  lastValidBlockHeight: z.string().check(z.regex(/^\d{1,18}$/)),
  reported: z.object({ priceImpactPct: z.string() }),
});

/** One attempt that passed: the checked transaction, the terms it was held to, the quote and the build behind it. */
interface Passed {
  readonly inspected: InspectedSale;
  readonly terms: SaleTerms;
  readonly own: Extract<OrderOutcome, { kind: 'ok' }>;
  readonly build: z.infer<typeof builtAnswer>;
}

const sol = (lamports: bigint): string => fromBaseUnits(lamports, 9).toFixed();
const percentText = (value: Decimal): string => formatDecimal(value, { places: 2, rounding: 'half-up', trim: true });

interface Prepared {
  readonly review: SaleReview;
  readonly request: SaleRequest;
  readonly inspected: InspectedSale;
  readonly terms: SaleTerms;
  readonly lastValidBlockHeight: number;
}

/** The account as the chain has it now, classified exactly as the wallet reading classifies it. */
function freshAccount(account: string, program: 'token' | 'token-2022', mint: string, owner: string, rows: Rows, nowMs: number) {
  const row = rows.get(account);
  if (!row) return null;
  const mintRead = (address: string): MintRead => {
    const found = rows.get(address);
    const kind = found ? tokenProgramOf(found.owner) : null;
    if (!found || kind === null) return { ok: false, reason: 'missing' };
    const decoded = decodeMintData(fromBase64(found.data[0]), kind);
    return decoded.ok ? { ok: true, mint: decoded.value } : { ok: false, reason: decoded.reason };
  };
  const lamports = row.lamports === null ? null : (tryParseU64(row.lamports) ?? null);
  const classified = classifyTokenAccount({ pubkey: account, program, chain: { owner: row.owner, lamports, data: fromBase64(row.data[0]) }, wallet: owner, mintRead, nowMs });
  return classified.mint === mint ? classified : null;
}

export function createSaleController(deps: SaleControllerDeps) {
  let latest: Prepared | null = null;

  async function prepare(viewed: ViewedWallet, request: SaleRequest): Promise<SaleReviewResult> {
    latest = null;
    const { holding } = request;
    const owner = viewed.address;
    const mint = holding.mint;
    const refused = (kind: 'not-offered' | 'not-sold', explanation: string): SaleReviewResult => ({ kind, explanation });
    if (!deps.executor.maySell(owner, mint)) return refused('not-sold', RUN_TEXT.saleElsewhere);

    // ---- the holding, as the chain has it now -------------------------------------------------------------------------
    const program = holding.accounts[0].program;
    const account = await associatedTokenAddress(owner, mint, program);
    const wrapped = await associatedTokenAddress(owner, WRAPPED_SOL_MINT, 'token');
    const rows = await readRows(deps.rpc, [account, mint, owner, wrapped, RENT_SYSVAR]);
    const held = freshAccount(account, program, mint, owner, rows, deps.clock.now());
    if (!held) return refused('not-offered', holding.accounts.some((a) => a.address === account) ? SALE_TEXT.nothingToSell : SALE_TEXT.notMainAccount);
    const analysis = analyzeAccount(held);
    if (analysis.sale.kind === 'not-here') return refused('not-offered', analysis.sale.sentence);
    if (analysis.sale.kind === 'none' || held.amount === null || held.decimals === null) return refused('not-offered', held.amount === 0n ? SALE_TEXT.nothingToSell : analysis.explanation);
    const amount = request.amount ?? held.amount;
    if (amount <= 0n || amount > held.amount) return refused('not-offered', SALE_TEXT.lessHeld);

    // ---- can the wallet pay for it --------------------------------------------------------------------------------------
    const sysvar = rows.get(RENT_SYSVAR);
    const bytes = sysvar ? fromBase64(sysvar.data[0]) : new Uint8Array(0);
    const walletMinimum = walletRentMinimum(bytes);
    const temporaryRent = walletRentMinimum(bytes, SALE.tokenAccountBytes);
    const balance = tryParseU64(rows.get(owner)?.lamports ?? '0');
    if (walletMinimum === null || temporaryRent === null || balance === undefined) return refused('not-sold', RUN_TEXT.noNetwork);
    const wrappedRow = rows.get(wrapped);
    const wrappedHeld = wrappedRow ? (accountStateFromRaw({ address: wrapped, lamports: 0n, owner: wrappedRow.owner, data: fromBase64(wrappedRow.data[0]), decodeAddress: base58Of32Bytes }).token?.amount ?? 0n) : 0n;
    const shortOfSol = (feeLamports: bigint): SaleReviewResult | null => {
      const needed = (wrappedRow ? 0n : temporaryRent) + feeLamports;
      return covers(balance, needed, walletMinimum) ? null : refused('not-offered', SALE_TEXT.needsSol(sol(walletMinimum + needed - balance)));
    };
    const early = shortOfSol(BASE_FEE_LAMPORTS_PER_SIGNATURE);
    if (early) return early;

    // ---- quote, build, check: twice at most, each from new answers -------------------------------------------------------
    const slippageBps = request.slippageBps ?? SLIPPAGE_BPS.default;
    const hook = held.mintExtensions.find((e) => e.kind === 'transferHook');
    const inputMint = { address: mint, token2022: program === 'token-2022', transferHookProgram: hook?.kind === 'transferHook' ? hook.programId : null, unknownExtension: held.condition.kind === 'unknown-extension' };
    /** `short`: attempts whose only fault was a price: the setting's slippage, and an output under the floor. */
    const attempts: { passed?: Passed; short: number } = { short: 0 };
    let quoteDown = false;
    let check: Awaited<ReturnType<typeof checkSaleTwice>>;
    try {
      check = await checkSaleTwice(async (): Promise<Verdict> => {
        quoteDown = true;
        const own = await deps.order({ inputMint: mint, outputMint: WRAPPED_SOL_MINT, amount });
        quoteDown = false;
        if (own.kind !== 'ok') throw new SaleRefused(own.tooMuch ? 'not-all-at-once' : 'no-quote');
        // The least this client will accept: its own quote, less the one point a route may fall short, less the slippage setting.
        const floor = (own.outAmount * BigInt(10_000 - THRESHOLDS.priceMovedBps)) / 10_000n;
        const terms: SaleTerms = { user: owner, inputAccount: account, inputMint, requestedAmount: amount, minimumReceived: minimumReceivedFor(floor, BigInt(slippageBps)) };
        let build: z.infer<typeof builtAnswer>;
        try {
          const answer = z.safeParse(builtAnswer, await deps.build({ inputMint: mint, outputMint: WRAPPED_SOL_MINT, amount: amount.toString(), taker: owner, slippageBps }));
          if (!answer.success) throw new ReadError('bad_answer');
          build = answer.data;
        } catch (error) {
          if (error instanceof ReadError && (error.apiCode === 'no_quote' || error.apiCode === 'not_all_at_once')) throw new SaleRefused(error.apiCode === 'no_quote' ? 'no-quote' : 'not-all-at-once');
          throw error;
        }
        const inspected = await inspectSale(build, clientTerms(terms), deps.node);
        const route = routeArgumentsOf(inspected.tx);
        if (route && route.slippageBps !== slippageBps) return { ok: false, violations: [{ code: 'route_slippage_mismatch', message: 'the route does not carry the slippage setting' }] };
        if (!inspected.verdict.ok) {
          if (route && route.quotedOutAmount < floor && inspected.verdict.violations.every((v) => v.code === 'route_minimum_below_agreed')) attempts.short += 1;
          return inspected.verdict;
        }
        attempts.passed = { inspected, terms, own, build };
        return inspected.verdict;
      });
    } catch (error) {
      if (!(error instanceof SaleRefused)) throw error;
      return refused('not-sold', error.reason === 'no-quote' ? SALE_TEXT.noQuote : SALE_TEXT.notAllAtOnce);
    }
    if (check.kind === 'blocked') return refused('not-sold', quoteDown ? SALE_TEXT.quoteFailed : attempts.short === check.attempts.length ? SALE_TEXT.routeShort : check.message);

    // ---- what the checked transaction says -----------------------------------------------------------------------------
    const { inspected, terms, own, build } = attempts.passed!;
    const route = routeArgumentsOf(inspected.tx)!;
    const feeLamports = feeLamportsOf(inspected.tx);
    const short = shortOfSol(feeLamports);
    if (short) return short;
    const expected = route.quotedOutAmount;
    const minimum = minimumReceivedFor(expected, BigInt(route.slippageBps));
    const loss = priceLoss(own.priceImpact, build.reported.priceImpactPct);
    const percent = loss === null ? null : percentText(mul(loss, fromInteger(100n)));
    const confirmImpact = !needsImpactConfirmation(loss) ? null : loss === null ? SALE_TEXT.confirmImpactUnknown : SALE_TEXT.confirmImpact(percent!, sol(lostToImpact(expected, loss)));
    const row = request.rowQuote ?? null;
    const moved = row !== null && row.amount === amount && own.outAmount < (row.outLamports * BigInt(10_000 - THRESHOLDS.priceMovedBps)) / 10_000n;
    const confirmMoved = moved ? SALE_TEXT.priceMoved(sol(row.outLamports), sol(own.outAmount)) : null;
    const solUsd = (await deps.solPrice())?.usd ?? null;
    const share = (value: Decimal) => formatUsd(div(mul(value, fromInteger(amount)), fromInteger(holding.raw)), 'down');
    const token = holding.reading.marketData === 'read' ? holding.reading.token : null;
    const lines = [
      SALE_TEXT.selling(fromBaseUnits(amount, held.decimals).toFixed(), token?.symbol || mint),
      ...(holding.listedValueUsd ? [SALE_TEXT.listed(share(holding.listedValueUsd))] : holding.oldValueUsd ? [SALE_TEXT.oldListed(share(holding.oldValueUsd))] : []),
      SALE_TEXT.expected(sol(expected), solUsd ? formatUsd(mul(fromBaseUnits(expected, 9), solUsd), 'down') : null),
      SALE_TEXT.atLeast(sol(minimum), percentText(div(fromInteger(BigInt(route.slippageBps)), fromInteger(100n)))),
      percent === null ? SALE_TEXT.impactUnknown : SALE_TEXT.impact(percent),
      SALE_TEXT.fee(sol(feeLamports)),
      ...(wrappedHeld > 0n ? [SALE_TEXT.wrapped(sol(wrappedHeld))] : []),
      SALE_TEXT.route(route.steps),
      SALE_TEXT.quotedAt(new Date(own.quotedAt).toISOString().slice(11, 19)),
    ];
    const review: SaleReview = Object.freeze({
      ...{ owner, mint, account, amount, emptiesAccount: amount === held.amount },
      ...{ expectedLamports: expected, minimumLamports: minimum, slippageBps: route.slippageBps, feeLamports },
      ...{ priceLoss: loss, confirmImpact, confirmMoved, quotedAt: own.quotedAt, permission: deps.session.mayAct(viewed), lines },
    });
    latest = { review, request, inspected, terms, lastValidBlockHeight: parseInt(build.lastValidBlockHeight, 10) };
    return { kind: 'review', review };
  }

  /** A review from new answers. Reads and builds; signs nothing. */
  async function review(viewed: ViewedWallet, request: SaleRequest): Promise<SaleReviewResult> {
    try {
      return await prepare(viewed, request);
    } catch (error) {
      if (error instanceof ReadError || isUpstreamError(error)) return { kind: 'not-sold', explanation: RUN_TEXT.noNetwork };
      throw error;
    }
  }

  /** Signs exactly what was reviewed, if the second confirmations it calls for are given and it is still young enough. */
  async function confirm(viewed: ViewedWallet, reviewed: SaleReview, accepted: { readonly impact?: boolean; readonly moved?: boolean } = {}): Promise<SaleResult> {
    const nothing = (explanation: string): SaleResult => ({ kind: 'not-signed', explanation, receivedLamports: null, soldAmount: null, lines: [], receipt: null });
    if (!latest || latest.review !== reviewed || viewed.address !== reviewed.owner) return nothing(SALE_TEXT.reviewAgain);
    const prepared = latest;
    const permission = deps.session.mayAct(viewed);
    if (!permission.allowed) return nothing(permission.explanation);
    if ((reviewed.confirmImpact !== null && accepted.impact !== true) || (reviewed.confirmMoved !== null && accepted.moved !== true)) return nothing(SALE_TEXT.confirmFirst);

    let height: unknown;
    try {
      height = await deps.rpc({ method: 'getBlockHeight' });
    } catch (error) {
      if (error instanceof ReadError) return nothing(RUN_TEXT.noNetwork);
      throw error;
    }
    latest = null; // once
    if (typeof height !== 'number' || deps.clock.now() - reviewed.quotedAt >= SALE.reviewMaxAgeMs || height + SALE.minBlocksLeft > prepared.lastValidBlockHeight) {
      const again = await review(viewed, prepared.request);
      return again.kind === 'review' ? { kind: 'review-again', explanation: SALE_TEXT.outOfDate, review: again.review } : nothing(again.explanation);
    }

    const { inspected, terms } = prepared;
    const job: Job = {
      purpose: 'swap',
      accounts: [reviewed.account],
      sale: { mint: reviewed.mint, account: reviewed.account, rawAmount: reviewed.amount },
      // The reviewed bytes, with their own blockhash: nothing is built again after the user has agreed.
      prepare: () => ({ bytes: inspected.bytes, blockhash: inspected.tx.blockhash, lastValidBlockHeight: prepared.lastValidBlockHeight }),
      terms: { sale: { inputAccount: terms.inputAccount, inputMint: terms.inputMint, requestedAmount: terms.requestedAmount.toString(), minimumReceived: terms.minimumReceived.toString() } },
      tables: inspected.tables,
    };
    const [report] = await deps.executor.submit(viewed, [job]);
    if (!report || report.signature === null) return nothing(report?.explanation ?? RUN_TEXT.noNetwork);

    const receipt = await deps.executor.receipt(viewed.address);
    const entry = receipt.transactions.find((t) => t.signature === report.signature);
    const outcome = entry?.outcome ?? report.outcome;
    const received = entry?.received ?? null;
    const sold = entry?.sold.find((s) => s.account === reviewed.account)?.rawAmount ?? null;
    const kind = outcome === 'confirmed' ? 'sold' : outcome === 'failed' ? 'failed' : 'unknown';
    const lines =
      kind === 'sold'
        ? [...(received && received.unwrappedLamports > 0n ? [SALE_TEXT.unwrapped(sol(received.unwrappedLamports))] : []), ...(reviewed.emptiesAccount ? [SALE_TEXT.emptied] : [])]
        : [];
    const explanation = kind !== 'sold' ? (entry?.explanation ?? report.explanation) : received ? SALE_TEXT.sold(sol(received.lamports)) : SALE_TEXT.soldUnread;
    return { kind, explanation, receivedLamports: received?.lamports ?? null, soldAmount: sold, lines, receipt };
  }

  return { review, confirm };
}

export type SaleController = ReturnType<typeof createSaleController>;
