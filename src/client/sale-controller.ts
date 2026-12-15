// R4.3: sell one token (SPEC 4.6; planning/R43_DESIGN.md). Headless. Every review is made from fresh answers: the account from the
// chain, a quote asked of Jupiter now, a transaction built by our server and then checked here as if the server were not trusted.
// What the screen shows is read from the checked bytes, and `confirm` signs those bytes or makes a new review: never anything else.
// One sale at a time (the executor's lock). Nothing but the sale is in the transaction.
import * as z from 'zod/mini';

import type { Mint } from '@core/address';
import { planBatches } from '@core/batch-planner';
import { classify } from '@core/classify';
import { analyzeAccount } from '@core/closability';
import { PRIORITY_FEE_CAP_LAMPORTS, RENT_SYSVAR, SALE, SLIPPAGE_BPS, WRAPPED_SOL_MINT } from '@core/constants';
import { RUN_TEXT } from '@core/copy/run';
import { SALE_TEXT } from '@core/copy/sale';
import { closingCovers, covers, walletRentMinimum } from '@core/funding';
import type { Clock } from '@core/io';
import type { ValuedHolding } from '@core/market';
import { div, formatDecimal, formatUsd, fromBaseUnits, fromInteger, mul, tryParseU64, type Decimal } from '@core/money';
import { lostToImpact, needsImpactConfirmation, priceLoss, priceMovedAgainst } from '@core/price-impact';
import type { Receipt } from '@core/receipt';
import {
  accountStateFromRaw,
  agreedMinimumFor,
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
import { tokenLabel } from '@core/token-label';
import { isUpstreamError } from '@core/upstream-error';
import { classifyTokenAccount, type MintRead, type WalletReading } from '@core/wallet-reading';

import { ReadError, type RpcCall } from './account-reader';
import type { SolPrice } from './enrichment';
import type { Executor, Job, Outcome } from './executor';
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
  /** The whole wallet as the chain has it now (`readWallet`): read only when a sale is short of SOL. */
  readonly wallet: (owner: string) => Promise<WalletReading>;
  readonly executor: Pick<Executor, 'submit' | 'maySell' | 'heldAccounts' | 'receipt'>;
  readonly session: Pick<WalletSession, 'mayAct'>;
  readonly clock: Clock;
}

export interface SaleRequest {
  /** The row being sold, with CoinGecko's value of it. */
  readonly holding: ValuedHolding;
  /** Raw units; the whole balance of the account when absent. */
  readonly amount?: bigint;
  readonly slippageBps?: (typeof SLIPPAGE_BPS.options)[number];
  /** The quote the row showed (`QuoteResult.quotedOut`) and the amount it was for: what "price moved" is measured against. Null
   * only when the row showed none. */
  readonly rowQuote: { readonly amount: bigint; readonly outLamports: bigint } | null;
  /** The amount is a part Jupiter was quoted taking (`partSaleOffer`): if its fresh quote no longer covers it, the refusal says so. */
  readonly offeredPart?: boolean;
}

/** Where a review is, as it is made: what it is waiting for now, and which try of the independent check it is. */
export interface SaleStage {
  readonly step: 'account' | 'quote' | 'build' | 'check';
  readonly attempt: 1 | 2;
}

/** When a review stops being signable (SPEC 4.6): it is not signed after this, and a new one is made and shown. */
export const reviewExpiresAt = (review: Pick<SaleReview, 'quotedAt'>): number => review.quotedAt + SALE.reviewMaxAgeMs;

export interface SaleReview {
  readonly owner: string;
  readonly mint: Mint;
  readonly account: string;
  readonly amount: bigint;
  /** The sale takes everything the account holds. */
  readonly emptiesAccount: boolean;
  /** What the account still holds after this sale; nothing when it is emptied. */
  readonly remainder: bigint;
  /** From the route instruction of the checked transaction. */
  readonly expectedLamports: bigint;
  readonly minimumLamports: bigint;
  /** What the expected SOL is worth at the SOL price read, rounded down; null when that price could not be read. */
  readonly expectedUsd: string | null;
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
  /** Every sentence of the review, in order: what a screen that draws structured figures too still has in full. */
  readonly lines: readonly string[];
  /** The review's other sentences: CoinGecko's listing of the amount, the impact, the fee, the wrapped SOL, the route and the time. */
  readonly facts: readonly string[];
  /** When the sale is of part of the account: its share and what stays unsold; null for the whole. */
  readonly partNote: string | null;
}

export type SaleReviewResult =
  | { readonly kind: 'review'; readonly review: SaleReview }
  /** `not-offered`: this holding cannot be sold here. `not-sold`: it may be, but nothing was built that may be signed. */
  | {
      readonly kind: 'not-offered' | 'not-sold';
      readonly explanation: string;
      /** The wallet is short of SOL for the fee and the temporary account: the title says so. */
      readonly lowSol?: true;
      /** Why each attempt failed, as codes (ours, or a violation's): for a log or a support message, never shown as wording. */
      readonly causes?: readonly string[];
      /** The independent check was tried twice and failed both times: what each try found (SPEC 4.6). Present only then. */
      readonly attempts?: readonly { readonly reason: 'violation' | 'error'; readonly codes: readonly string[] }[];
      /** Short of SOL, and closing these empty accounts first would cover it. Offered, never done by itself. */
      readonly closeFirst?: { readonly accounts: readonly string[]; readonly rentLamports: bigint };
    };

export type SaleResult =
  | { readonly kind: 'review-again'; readonly explanation: string; readonly review: SaleReview }
  | {
      /** `unknown`: sent, and not known to have landed. */
      readonly kind: 'sold' | 'failed' | 'unknown' | 'not-signed';
      /** What became of the transaction itself: the title is chosen from this, never from `kind` (`unknown` covers several). Null when nothing was sent. */
      readonly outcome: Outcome | null;
      readonly explanation: string;
      /** SOL the route paid and tokens that left, from the chain's record; null until it can be read. */
      readonly receivedLamports: bigint | null;
      readonly soldAmount: bigint | null;
      readonly lines: readonly string[];
      readonly receipt: Receipt | null;
      /** A sale of everything the account held leaves it empty: it can be closed, as a transaction of its own. */
      readonly closeOffer: { readonly account: string; readonly rentLamports: bigint } | null;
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

const NOTHING = new Map<string, never>();
const sol = (lamports: bigint): string => fromBaseUnits(lamports, 9).toFixed();
const percentText = (value: Decimal): string => formatDecimal(value, { places: 2, rounding: 'half-up', trim: true });

interface Prepared {
  readonly review: SaleReview;
  readonly request: SaleRequest;
  readonly inspected: InspectedSale;
  readonly terms: SaleTerms;
  readonly lastValidBlockHeight: number;
  /** The lamports of the account sold from. */
  readonly accountRent: bigint;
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

/** The share of what the account holds, in whole percent rounded down, so it never claims more than is sold. */
function shareText(amount: bigint, held: bigint): string {
  const percent = (amount * 100n) / held;
  return percent < 1n ? 'less than 1%' : `${percent}%`;
}

export function createSaleController(deps: SaleControllerDeps) {
  let latest: Prepared | null = null;

  async function prepare(viewed: ViewedWallet, request: SaleRequest, onStage: (stage: SaleStage) => void): Promise<SaleReviewResult> {
    latest = null;
    onStage({ step: 'account', attempt: 1 });
    const { holding } = request;
    const owner = viewed.address;
    const mint = holding.mint;
    const refused = (kind: 'not-offered' | 'not-sold', explanation: string): SaleReviewResult => ({ kind, explanation });
    // An earlier sale that has since settled or expired lets go of its lock first: only a live one holds the token.
    const earlier = await deps.executor.heldAccounts(owner);
    const program = holding.accounts[0].program;
    const account = await associatedTokenAddress(owner, mint, program);
    // An earlier sale that may still land is said as that: "another tab" is only for a sale that this browser's other tab is making.
    if (!deps.executor.maySell(owner, mint)) return refused('not-sold', earlier.includes(account) ? SALE_TEXT.heldEarlier : RUN_TEXT.saleElsewhere);

    // ---- the holding, as the chain has it now -------------------------------------------------------------------------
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
    const shortOfSol = async (feeLamports: bigint): Promise<SaleReviewResult | null> => {
      const needed = (wrappedRow ? 0n : temporaryRent) + feeLamports;
      if (covers(balance, needed, walletMinimum)) return null;
      const shortfall = sol(walletMinimum + needed - balance);
      // If the whole wallet cannot be read there is no offer, and the shortfall is still said.
      const reading = await deps.wallet(owner).catch((error: unknown) => {
        if (error instanceof ReadError) return null;
        throw error;
      });
      const empty = new Set(reading ? classify(reading.accounts, NOTHING, NOTHING).empty.filter((a) => analyzeAccount(a).closability.kind === 'close').map((a) => a.address as string) : []);
      const closeFirst = reading ? closingCovers(planBatches({ reading, only: empty, priorityEstimate: null }).closes, balance, needed, walletMinimum) : null;
      if (!closeFirst) return { kind: 'not-offered', explanation: SALE_TEXT.needsSol(shortfall), lowSol: true };
      return { kind: 'not-offered', explanation: SALE_TEXT.needsSolOrClose(shortfall, closeFirst.accounts.length, sol(closeFirst.rentLamports)), closeFirst, lowSol: true };
    };
    const early = await shortOfSol(BASE_FEE_LAMPORTS_PER_SIGNATURE);
    if (early) return early;

    // ---- quote, build, check: twice at most, each from new answers -------------------------------------------------------
    const slippageBps = request.slippageBps ?? SLIPPAGE_BPS.default;
    const hook = held.mintExtensions.find((e) => e.kind === 'transferHook');
    const inputMint = { address: mint, token2022: program === 'token-2022', transferHookProgram: hook?.kind === 'transferHook' ? hook.programId : null, unknownExtension: held.condition.kind === 'unknown-extension' };
    /** `short`: attempts whose only fault was a price: the setting's slippage, and an output under the floor. */
    const attempts: { passed?: Passed; short: number } = { short: 0 };
    let quoteDown = false;
    let check: Awaited<ReturnType<typeof checkSaleTwice>>;
    let tries = 0;
    try {
      check = await checkSaleTwice(async (): Promise<Verdict> => {
        tries += 1;
        const attempt = tries === 1 ? 1 : 2;
        onStage({ step: 'quote', attempt });
        quoteDown = true;
        const own = await deps.order({ inputMint: mint, outputMint: WRAPPED_SOL_MINT, amount });
        quoteDown = false;
        if (own.kind !== 'ok') throw new SaleRefused(own.tooMuch ? 'not-all-at-once' : 'no-quote');
        // The least this client will accept: its own quote, less the one point a route may fall short, less the slippage setting.
        const terms: SaleTerms = { user: owner, inputAccount: account, inputMint, requestedAmount: amount, minimumReceived: agreedMinimumFor(own.outAmount, BigInt(slippageBps)) };
        let build: z.infer<typeof builtAnswer>;
        onStage({ step: 'build', attempt });
        try {
          const answer = z.safeParse(builtAnswer, await deps.build({ inputMint: mint, outputMint: WRAPPED_SOL_MINT, amount: amount.toString(), taker: owner, slippageBps }));
          if (!answer.success) throw new ReadError('bad_answer');
          build = answer.data;
        } catch (error) {
          if (error instanceof ReadError && (error.apiCode === 'no_quote' || error.apiCode === 'not_all_at_once')) throw new SaleRefused(error.apiCode === 'no_quote' ? 'no-quote' : 'not-all-at-once');
          throw error;
        }
        onStage({ step: 'check', attempt });
        const inspected = await inspectSale(build, clientTerms(terms), deps.node);
        const route = routeArgumentsOf(inspected.tx);
        if (route && route.slippageBps !== slippageBps) return { ok: false, violations: [{ code: 'route_slippage_mismatch', message: 'the route does not carry the slippage setting' }] };
        if (!inspected.verdict.ok) {
          // The route itself would pay less than the point allowed under the quote: that is the price, not a fault in the bytes.
          if (route && minimumReceivedFor(route.quotedOutAmount, BigInt(slippageBps)) < terms.minimumReceived && inspected.verdict.violations.every((v) => v.code === 'route_minimum_below_agreed')) attempts.short += 1;
          return inspected.verdict;
        }
        attempts.passed = { inspected, terms, own, build };
        return inspected.verdict;
      });
    } catch (error) {
      if (!(error instanceof SaleRefused)) throw error;
      // A part that was quoted a moment ago and is not any more: said as that, and never stepped down to a smaller one.
      if (request.offeredPart === true) return refused('not-sold', SALE_TEXT.partGone);
      return refused('not-sold', error.reason === 'no-quote' ? SALE_TEXT.noQuote : SALE_TEXT.notAllAtOnce);
    }
    if (check.kind === 'blocked') {
      const explanation = quoteDown ? SALE_TEXT.quoteFailed : attempts.short === check.attempts.length ? SALE_TEXT.routeShort : check.message;
      return { kind: 'not-sold', explanation, causes: check.attempts.flatMap((a) => a.codes), attempts: check.attempts };
    }

    // ---- what the checked transaction says -----------------------------------------------------------------------------
    const { inspected, terms, own, build } = attempts.passed!;
    const route = routeArgumentsOf(inspected.tx)!;
    const feeLamports = feeLamportsOf(inspected.tx);
    const short = await shortOfSol(feeLamports);
    if (short) return short;
    const expected = route.quotedOutAmount;
    const minimum = minimumReceivedFor(expected, BigInt(route.slippageBps));
    const loss = priceLoss(own.priceImpact, build.reported.priceImpactPct);
    const percent = loss === null ? null : percentText(mul(loss, fromInteger(100n)));
    const confirmImpact = !needsImpactConfirmation(loss) ? null : loss === null ? SALE_TEXT.confirmImpactUnknown : SALE_TEXT.confirmImpact(percent!, sol(lostToImpact(expected, loss)));
    // The fresh figure is the worse of the quote and what the built route pays; what the user saw is scaled to this amount.
    const fresh = expected < own.outAmount ? expected : own.outAmount;
    const seen = request.rowQuote;
    const confirmMoved = seen && priceMovedAgainst(seen, { amount, outLamports: fresh }) ? SALE_TEXT.priceMoved(sol((seen.outLamports * amount) / seen.amount), sol(fresh)) : null;
    const solUsd = (await deps.solPrice())?.usd ?? null;
    const share = (value: Decimal) => formatUsd(div(mul(value, fromInteger(amount)), fromInteger(holding.raw)), 'down');
    const token = holding.reading.marketData === 'read' ? holding.reading.token : null;
    const name = tokenLabel(mint, token?.symbol);
    const selling = SALE_TEXT.selling(fromBaseUnits(amount, held.decimals).toFixed(), name);
    const partNote = amount < held.amount ? SALE_TEXT.partOnly(shareText(amount, held.amount), fromBaseUnits(held.amount - amount, held.decimals).toFixed(), name) : null;
    const listed = holding.listedValueUsd ? [SALE_TEXT.listed(share(holding.listedValueUsd))] : holding.oldValueUsd ? [SALE_TEXT.oldListed(share(holding.oldValueUsd))] : [];
    const expectedUsd = solUsd ? formatUsd(mul(fromBaseUnits(expected, 9), solUsd), 'down') : null;
    const expectedLine = SALE_TEXT.expected(sol(expected), expectedUsd);
    const atLeastLine = SALE_TEXT.atLeast(sol(minimum), percentText(div(fromInteger(BigInt(route.slippageBps)), fromInteger(100n))));
    const rest = [
      percent === null ? SALE_TEXT.impactUnknown : SALE_TEXT.impact(percent),
      SALE_TEXT.fee(sol(feeLamports), sol(BASE_FEE_LAMPORTS_PER_SIGNATURE + BigInt(PRIORITY_FEE_CAP_LAMPORTS.swap))),
      ...(wrappedHeld > 0n ? [SALE_TEXT.wrapped(sol(wrappedHeld))] : []),
      SALE_TEXT.route(route.steps),
      SALE_TEXT.quotedAt(new Date(own.quotedAt).toISOString().slice(11, 19)),
    ];
    const facts = [...listed, ...rest];
    const lines = [selling, ...(partNote ? [partNote] : []), ...listed, expectedLine, atLeastLine, ...rest];
    const review: SaleReview = Object.freeze({
      ...{ owner, mint, account, amount, emptiesAccount: amount === held.amount, remainder: held.amount - amount },
      ...{ expectedLamports: expected, minimumLamports: minimum, expectedUsd, slippageBps: route.slippageBps, feeLamports },
      ...{ priceLoss: loss, confirmImpact, confirmMoved, quotedAt: own.quotedAt, permission: deps.session.mayAct(viewed), lines, facts, partNote },
    });
    latest = { review, request, inspected, terms, lastValidBlockHeight: parseInt(build.lastValidBlockHeight, 10), accountRent: held.lamports ?? 0n };
    return { kind: 'review', review };
  }

  /** A review from new answers. Reads and builds; signs nothing. */
  async function review(viewed: ViewedWallet, request: SaleRequest, onStage: (stage: SaleStage) => void = () => {}): Promise<SaleReviewResult> {
    try {
      return await prepare(viewed, request, onStage);
    } catch (error) {
      if (error instanceof ReadError || isUpstreamError(error)) return { kind: 'not-sold', explanation: RUN_TEXT.noNetwork };
      throw error;
    }
  }

  /** Signs exactly what was reviewed, if the second confirmations it calls for are given and it is still young enough. */
  async function confirm(viewed: ViewedWallet, reviewed: SaleReview, accepted: { readonly impact?: boolean; readonly moved?: boolean } = {}, onStage: (stage: SaleStage) => void = () => {}): Promise<SaleResult> {
    const nothing = (explanation: string): SaleResult => ({ kind: 'not-signed', outcome: null, explanation, receivedLamports: null, soldAmount: null, lines: [], receipt: null, closeOffer: null });
    if (!latest || latest.review !== reviewed || viewed.address !== reviewed.owner) return nothing(SALE_TEXT.reviewAgain);
    const prepared = latest;
    const permission = deps.session.mayAct(viewed);
    if (!permission.allowed) return nothing(permission.explanation);
    if ((reviewed.confirmImpact !== null && accepted.impact !== true) || (reviewed.confirmMoved !== null && accepted.moved !== true)) return nothing(SALE_TEXT.confirmFirst);

    // Once: the review is taken before anything is awaited, so a second call finds nothing to sign.
    latest = null;
    let height: unknown;
    try {
      height = await deps.rpc({ method: 'getBlockHeight' });
    } catch (error) {
      if (error instanceof ReadError) return nothing(RUN_TEXT.noNetwork);
      throw error;
    }
    if (typeof height !== 'number' || deps.clock.now() - reviewed.quotedAt >= SALE.reviewMaxAgeMs || height + SALE.minBlocksLeft > prepared.lastValidBlockHeight) {
      // What the user saw last is now this review's figure, not the row's: the new one is measured against it.
      const again = await review(viewed, { ...prepared.request, rowQuote: { amount: reviewed.amount, outLamports: reviewed.expectedLamports } }, onStage);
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
    if (!report || report.signature === null) {
      const unsent = nothing(report?.explanation ?? RUN_TEXT.noNetwork);
      return unsent.kind === 'not-signed' ? { ...unsent, outcome: report?.outcome ?? null } : unsent;
    }

    const receipt = await deps.executor.receipt(viewed.address);
    const entry = receipt.transactions.find((t) => t.signature === report.signature);
    const outcome = entry?.outcome ?? report.outcome;
    const received = entry?.received ?? null;
    const sold = entry?.sold.find((s) => s.account === reviewed.account)?.rawAmount ?? null;
    const kind = outcome === 'confirmed' ? 'sold' : outcome === 'failed' ? 'failed' : 'unknown';
    const closeOffer = kind === 'sold' && reviewed.emptiesAccount ? { account: reviewed.account, rentLamports: prepared.accountRent } : null;
    const lines = [...(received?.note ? [received.note] : []), ...(closeOffer ? [SALE_TEXT.emptied(sol(closeOffer.rentLamports))] : [])];
    const explanation = kind !== 'sold' ? (entry?.explanation ?? report.explanation) : received ? SALE_TEXT.sold(sol(received.lamports)) : SALE_TEXT.soldUnread;
    return { kind, outcome, explanation, receivedLamports: received?.lamports ?? null, soldAmount: sold, lines, receipt, closeOffer };
  }

  return { review, confirm };
}

export type SaleController = ReturnType<typeof createSaleController>;
