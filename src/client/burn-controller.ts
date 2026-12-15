// R4.2: burn and close (SPEC 4.5, 6, 8.4; planning/R42_DESIGN.md). Headless. A burn cannot be undone, so: the burn gate alone says
// what may be ticked; one token is ticked at a time and nothing is ticked for the user; typed text is asked where a mistake could
// cost; and the gate runs again before building, so that what is signed rests on answers given moments before. A burn is made only
// of what was shown: the same accounts and amounts, with the consent stamped on the gate's own approval (R4.3).
// Closing the empty accounts is a separate choice (R4.3): only when it is ticked too do they close first.
import type { Mint } from '@core/address';
import { planBatches } from '@core/batch-planner';
import { classify } from '@core/classify';
import { analyzeAccount } from '@core/closability';
import { BATCH, MARKET_RECORD, PRIORITY_FEE_CAP_LAMPORTS } from '@core/constants';
import { grantConsent, requiredTexts, typedMatches, type ConsentedBurn, type RequiredText } from '@core/consent';
import { BURN_TEXT } from '@core/copy/burn';
import { CHECKED_ROW, KEEP_REASON } from '@core/copy/gate';
import { FALLBACK_TEXT } from '@core/copy/fallback';
import { RUN_TEXT } from '@core/copy/run';
import { afterSomeWasSent } from '@core/copy/wallet';
import type { QuoteResult, TokenAccount } from '@core/domain';
import type { CoinGeckoState } from '@core/fallback';
import type { GateApproved } from '@core/gate';
import { mintedByProgram, type GateVerdict } from '@core/gate/evaluator';
import type { MarketReading } from '@core/market';
import { fromBaseUnits, sum, type Decimal } from '@core/money';
import type { Receipt } from '@core/receipt';
import { BASE_FEE_LAMPORTS_PER_SIGNATURE } from '@core/solana';
import type { UntrustedText } from '@core/untrusted-text';
import type { WalletReading } from '@core/wallet-reading';

import { ReadError } from './account-reader';
import { createBurnCheck, type BurnCheckDeps } from './burn-check';
import type { Executor, RunReport, RunStage, WalletRequest } from './executor';
import type { Permission, ViewedWallet, WalletSession } from './wallet/session';

export interface BurnControllerDeps extends Omit<BurnCheckDeps, 'wallet'> {
  /** The wallet as the chain has it now (`readWallet`). */
  readonly wallet: (owner: string) => Promise<WalletReading>;
  readonly executor: Pick<Executor, 'run' | 'receipt' | 'subscribe'>;
  readonly session: Pick<WalletSession, 'mayAct'>;
  /** `enrichment.status.state`. While CoinGecko is unavailable nothing is offered or burned, whatever evidence was kept. */
  readonly coingecko: () => CoinGeckoState;
}

/** What the screen read and quoted. The candidates come from classifying it. */
export interface BurnScreen {
  readonly accounts: readonly TokenAccount[];
  readonly readings: ReadonlyMap<string, MarketReading>;
  readonly quotes: ReadonlyMap<string, QuoteResult>;
}

export interface BurnRow {
  readonly mint: Mint;
  /** Only an `offered` row can be ticked: the burn gate approved it. */
  readonly state: 'not-checked' | 'offered' | 'kept' | 'sellable' | 'burned';
  readonly ticked: boolean;
  readonly unlisted: boolean;
  readonly name: UntrustedText | null;
  readonly symbol: UntrustedText | null;
  /** The row's sentence: the warning of an unlisted token on offer, why a token is kept, or that it was not checked. */
  readonly text: string | null;
}

export interface BurnItem {
  readonly mint: Mint;
  readonly name: UntrustedText | null;
  readonly symbol: UntrustedText | null;
  readonly unlisted: boolean;
  /** What will be destroyed, in whole tokens as a wallet shows them. */
  readonly amount: string;
  /** CoinGecko's value of it, current or old; null when it has none. */
  readonly valueUsd: Decimal | null;
  /** Each account with the raw balance shown; nothing else may be burned. */
  readonly accounts: ReadonlyMap<string, bigint>;
  readonly rentLamports: bigint;
  readonly warning: string | null;
  readonly required: RequiredText;
  /** The sentence asking for the typed text; null when the tick is enough. */
  readonly ask: string | null;
}

export interface BurnReview {
  readonly owner: string;
  /** Exactly what will be burned. */
  readonly items: readonly BurnItem[];
  /** Empty accounts closed before any burn; null when closing them was not ticked, or there are none. */
  readonly closeFirst: { readonly accounts: readonly string[]; readonly rentLamports: bigint; readonly walletRequests: number } | null;
  /**
   * How often the wallet is asked, as planned: the closes first, then the burns. One more when the checks lapse before the
   * approval, or when the wallet has too little SOL for the first fee and one transaction has to go first.
   */
  readonly walletRequests: number;
  /** The rent of the burned accounts. */
  readonly rentLamports: bigint;
  readonly maxFeeLamports: bigint;
  readonly permission: Permission;
  readonly lines: readonly string[];
}

export interface BurnResult {
  /** `nothing-burned`: no burn was sent (empty accounts may have been closed). `failed`: one was sent and is not known to have landed. */
  readonly kind: 'done' | 'partial' | 'failed' | 'nothing-burned';
  readonly explanation: string;
  readonly burned: readonly Mint[];
  readonly kept: readonly { readonly mint: Mint; readonly reason: string }[];
  /** Tokens whose typed text did not match; the review can still be confirmed. */
  readonly mismatched: readonly Mint[];
  readonly receipt: Receipt | null;
}

export interface BurnState {
  readonly phase: 'idle' | 'checking' | 'choosing' | 'review' | 'running' | 'finished';
  readonly rows: readonly BurnRow[];
  /** Whether closing the empty accounts was chosen as well. */
  readonly emptiesTicked: boolean;
  /** The gate's verdicts: `classifyChecked` turns them into the screen's statuses and totals. */
  readonly checks: ReadonlyMap<Mint, GateVerdict>;
  readonly stage: RunStage;
  readonly request: (WalletRequest & { readonly text: string }) | null;
  readonly result: BurnResult | null;
  /** While the gate runs: tokens judged so far, of those asked. */
  readonly progress: { readonly done: number; readonly total: number } | null;
  /** A review is being prepared: no tick can change under it. */
  readonly reviewing: boolean;
}

/** How often a burn is gated and built before giving up: once, and once more if the approvals lapsed before the wallet. */
const ATTEMPTS = 2;
const NOTHING = new Map<string, never>();
const sol = (lamports: bigint): string => fromBaseUnits(lamports, 9).toFixed();
const symbolIn = (reading: MarketReading | undefined) => (reading?.marketData === 'read' ? reading.token : null);

const overLimit = (verdict: GateVerdict): boolean => verdict.kind === 'keep' && verdict.reasons.includes('run-limit');

function rowOf(row: BurnRow, verdict: GateVerdict): BurnRow {
  if (verdict.kind === 'eligible') {
    const checkedAt = verdict.evidence.quotedAt;
    const text = row.unlisted ? BURN_TEXT.unlisted : checkedAt === null ? null : CHECKED_ROW.noMarket(new Date(checkedAt).toISOString().slice(0, 10));
    return { ...row, state: 'offered', ticked: false, text };
  }
  // Not checked because the run had checked its share: it stays unchecked.
  if (overLimit(verdict)) return { ...row, state: 'not-checked', ticked: false, text: BURN_TEXT.notChecked };
  if (verdict.quote?.result.kind === 'ok') return { ...row, state: 'sellable', ticked: false, text: KEEP_REASON.sells };
  const text = verdict.reasons.includes('program-minted') ? KEEP_REASON['program-minted'] : verdict.reasons.map((r) => KEEP_REASON[r]).join(' ');
  return { ...row, state: 'kept', ticked: false, text };
}

const consentOf = (verdict: GateVerdict, unlisted: boolean) => ({ mint: verdict.mint, symbol: unlisted ? null : verdict.consent.symbol, typed: verdict.consent.typed });

export function createBurnController(deps: BurnControllerDeps) {
  const listeners = new Set<(state: BurnState) => void>();
  let state: BurnState = { phase: 'idle', rows: [], emptiesTicked: false, checks: new Map(), stage: 'idle', request: null, result: null, progress: null, reviewing: false };
  const set = (next: Partial<BurnState>) => {
    state = { ...state, ...next };
    for (const listener of listeners) listener(state);
  };
  let open: { readonly viewed: ViewedWallet; readonly screen: BurnScreen; readonly check: ReturnType<typeof createBurnCheck> } | null = null;
  let latest: BurnReview | null = null;
  /** The wallet's symbols as the latest review saw them: what its typed texts were derived from. */
  let symbols: readonly { readonly mint: Mint; readonly symbol: UntrustedText | null }[] = [];
  /** Tokens an earlier run of this step already judged: they wait behind those it has not seen. */
  const judged = new Set<Mint>();

  const off = (): boolean => deps.coingecko().unavailable;
  const switchedOff = (row: BurnRow): BurnRow => ({ ...row, state: 'kept', ticked: false, text: FALLBACK_TEXT.burnOff });
  const busy = () => state.phase === 'checking' || state.phase === 'running' || state.reviewing;
  const idleOrThrow = () => {
    if (busy()) throw new Error('the controller is busy');
  };
  const current = () => {
    if (!open) throw new Error('the burn step is not open');
    return open;
  };
  const replaceRows = (verdicts: ReadonlyMap<Mint, GateVerdict>) => {
    // A token that was not checked has no verdict to show, and keeps its place ahead of those that were.
    const checked = [...verdicts].filter(([, v]) => !overLimit(v));
    for (const [mint] of checked) judged.add(mint);
    set({ rows: state.rows.map((r) => (verdicts.has(r.mint) ? rowOf(r, verdicts.get(r.mint)!) : r)), checks: new Map([...state.checks, ...checked]) });
  };

  /** Lists what the gate may be asked about, without asking anything: unlisted first (A3), program-minted last. */
  function start(viewed: ViewedWallet, screen: BurnScreen): readonly BurnRow[] {
    idleOrThrow();
    const check = createBurnCheck({ ...deps, wallet: () => deps.wallet(viewed.address) });
    open = { viewed, screen, check };
    latest = null;
    const { holdings } = classify(screen.accounts, screen.readings, screen.quotes);
    const rank = (h: (typeof holdings)[number]) => (judged.has(h.mint) ? 4 : mintedByProgram(h) ? 3 : h.flags.unlisted ? 0 : h.status === 'CantSellNow' ? 1 : 2);
    const rows = holdings
      .filter((h) => h.burn === 'if-gate-allows' && h.status !== 'Sellable' && h.status !== 'Blocked' && h.status !== 'Collectible')
      .sort((a, b) => rank(a) - rank(b) || (a.mint < b.mint ? -1 : 1))
      .map((h): BurnRow => {
        const token = symbolIn(screen.readings.get(h.mint));
        return { mint: h.mint, state: 'not-checked', ticked: false, unlisted: h.flags.unlisted, name: token?.name ?? null, symbol: token?.symbol ?? null, text: BURN_TEXT.notChecked };
      });
    set({ phase: 'choosing', rows: off() ? rows.map(switchedOff) : rows, emptiesTicked: false, checks: new Map(), stage: 'idle', request: null, result: null });
    return state.rows;
  }

  /** Puts the next tokens (or those named) to the burn gate: at most twelve a run. */
  async function check(mints?: readonly Mint[]): Promise<readonly BurnRow[]> {
    idleOrThrow();
    const { check: gate } = current();
    if (off()) {
      latest = null;
      set({ phase: 'choosing', rows: state.rows.map(switchedOff) });
      return state.rows;
    }
    const waiting = state.rows.filter((r) => r.state === 'not-checked').map((r) => r.mint);
    const asked = (mints ? waiting.filter((m) => mints.includes(m)) : waiting).slice(0, MARKET_RECORD.maxGateEvaluationsPerRun);
    if (asked.length === 0) return state.rows;
    latest = null;
    set({ phase: 'checking', progress: { done: 0, total: asked.length } });
    try {
      let done = 0;
      await gate.check(asked, (mint, verdict) => {
        if (verdict) replaceRows(new Map([[mint, verdict]]));
        set({ progress: { done: (done += 1), total: asked.length } });
      });
    } finally {
      set({ phase: 'choosing', progress: null });
    }
    return state.rows;
  }

  /** One token at a time: there is no way to tick several. */
  function tick(mint: Mint, ticked: boolean): boolean {
    if (state.reviewing) return false;
    idleOrThrow();
    const row = state.rows.find((r) => r.mint === mint);
    if (!row || row.state !== 'offered' || off()) return false;
    latest = null;
    set({ phase: 'choosing', rows: state.rows.map((r) => (r.mint === mint ? { ...r, ticked } : r)) });
    return true;
  }

  /** The empty accounts are a choice of their own: a burn does not bring them with it. */
  function tickEmpties(ticked: boolean): void {
    if (state.reviewing) return;
    idleOrThrow();
    current();
    latest = null;
    set({ phase: 'choosing', emptiesTicked: ticked });
  }

  /** The confirmation screen: what will be destroyed, what comes back and what must be typed. Reads the wallet; signs nothing. */
  async function review(): Promise<{ readonly kind: 'review'; readonly review: BurnReview } | { readonly kind: 'nothing'; readonly explanation: string }> {
    idleOrThrow();
    latest = null;
    set({ reviewing: true });
    try {
      return await reviewed();
    } finally {
      set({ reviewing: false });
    }
  }

  async function reviewed(): Promise<{ readonly kind: 'review'; readonly review: BurnReview } | { readonly kind: 'nothing'; readonly explanation: string }> {
    const { viewed, screen } = current();
    if (off()) return { kind: 'nothing', explanation: FALLBACK_TEXT.burnOff };
    const ticked = state.rows.filter((r) => r.ticked);
    const reading = await deps.wallet(viewed.address);
    const items: Omit<BurnItem, 'required' | 'ask'>[] = [];
    for (const row of ticked) {
      const held = reading.accounts.filter((a) => a.mint === row.mint && a.amount !== null && a.amount > 0n);
      const first = held[0];
      if (!first || first.decimals === null) continue;
      const raw = held.reduce((n, a) => n + (a.amount as bigint), 0n);
      const shown = held.every((a) => a.display !== null) ? sum(held.map((a) => a.display!.value)) : fromBaseUnits(raw, first.decimals);
      const verdict = state.checks.get(row.mint)!;
      items.push({
        mint: row.mint,
        name: row.name,
        // As the gate read it just now: what is typed, and compared again before burning.
        symbol: row.unlisted ? null : verdict.consent.symbol,
        unlisted: row.unlisted,
        amount: shown.toFixed(),
        valueUsd: verdict.consent.valueUsd,
        accounts: new Map(held.map((a) => [a.address as string, a.amount as bigint])),
        rentLamports: held.reduce((n, a) => n + (a.lamports ?? 0n), 0n),
        warning: row.unlisted ? BURN_TEXT.unlisted : null,
      });
    }
    if (items.length === 0) return { kind: 'nothing', explanation: BURN_TEXT.nothingTicked };

    symbols = [...new Set(reading.accounts.flatMap((a) => (a.mint !== null && a.amount !== null && a.amount > 0n ? [a.mint] : [])))].map((mint) => ({ mint, symbol: symbolIn(screen.readings.get(mint))?.symbol ?? null }));
    const required = requiredTexts(items.map((i) => consentOf(state.checks.get(i.mint)!, i.unlisted)), symbols);
    const ask = (mint: Mint, r: RequiredText) => (r === null ? null : r.kind === 'symbol' ? BURN_TEXT.typeSymbol(r.text) : BURN_TEXT.typeMint(r.text === mint ? 'all' : r.text.length));

    const empties = new Set(state.emptiesTicked ? classify(reading.accounts, NOTHING, NOTHING).empty.filter((a) => analyzeAccount(a).closability.kind === 'close').map((a) => a.address as string) : []);
    const closes = planBatches({ reading, only: empties, priorityEstimate: null });
    const closeFirst = closes.totals.accounts === 0 ? null : { accounts: closes.closes.flatMap((t) => t.accounts.map((a) => a.address as string)), rentLamports: closes.totals.rentLamports, walletRequests: closes.waves.length };
    const rentLamports = items.reduce((n, i) => n + i.rentLamports, 0n);
    // The burns are built only after the gate has run again: one transaction an account is the most they can be.
    const transactions = BigInt(closes.totals.transactions + items.reduce((n, i) => n + i.accounts.size, 0));
    const burned = items.reduce((n, i) => n + i.accounts.size, 0);
    const walletRequests = (closeFirst?.walletRequests ?? 0) + Math.ceil(Math.ceil(burned / BATCH.maxBurnClosePairsPerTransaction) / BATCH.maxTransactionsPerWave);
    const maxFeeLamports = transactions * (BASE_FEE_LAMPORTS_PER_SIGNATURE + BigInt(PRIORITY_FEE_CAP_LAMPORTS.closeOrBurn));
    latest = Object.freeze({
      owner: viewed.address,
      items: items.map((i) => ({ ...i, required: required.get(i.mint) ?? null, ask: ask(i.mint, required.get(i.mint) ?? null) })),
      closeFirst,
      walletRequests,
      rentLamports,
      maxFeeLamports,
      permission: deps.session.mayAct(viewed),
      lines: [...(closeFirst ? [BURN_TEXT.closeFirst(closeFirst.accounts.length, sol(closeFirst.rentLamports), closeFirst.walletRequests)] : []), BURN_TEXT.fees(sol(maxFeeLamports)), BURN_TEXT.confirmation(sol(rentLamports))],
    });
    set({ phase: 'review' });
    return { kind: 'review', review: latest };
  }

  /** The gate's approvals, if what it says now is still about exactly what was shown; else why not. */
  function stillCovers(item: BurnItem, verdict: GateVerdict | undefined): { readonly approvals: readonly GateApproved[] } | { readonly reason: string } {
    if (!verdict) return { reason: BURN_TEXT.changed };
    if (verdict.kind === 'keep') return { reason: verdict.quote?.result.kind === 'ok' ? BURN_TEXT.sellsNow : (rowOf(state.rows.find((r) => r.mint === item.mint)!, verdict).text ?? BURN_TEXT.changed) };
    const same = verdict.approvals.length === item.accounts.size && verdict.approvals.every((a) => item.accounts.get(a.account) === a.rawAmount);
    return same ? { approvals: verdict.approvals } : { reason: BURN_TEXT.changed };
  }

  /** Burns what `review` lists, or less: empty accounts first, then the gate again, then the burns at once. */
  async function confirm(review: BurnReview, typed: ReadonlyMap<Mint, string> = new Map()): Promise<BurnResult> {
    idleOrThrow();
    const refused = (explanation: string, mismatched: readonly Mint[] = []): BurnResult => ({ kind: 'nothing-burned', explanation, burned: [], kept: [], mismatched, receipt: null });
    if (!latest || latest !== review) return refused(BURN_TEXT.reviewAgain);
    if (off()) return refused(FALLBACK_TEXT.burnOff);
    const { viewed, check: gate } = current();
    const permission = deps.session.mayAct(viewed);
    if (!permission.allowed) return refused(permission.explanation);
    const mismatched = review.items.filter((i) => !typedMatches(i.required, typed.get(i.mint))).map((i) => i.mint);
    if (mismatched.length > 0) return refused(BURN_TEXT.mismatch, mismatched);
    latest = null; // once

    set({ phase: 'running', stage: 'planning', request: null, result: null });
    let burning = false;
    const unsubscribe = deps.executor.subscribe(({ stage, request }) => {
      const text = request ? BURN_TEXT.walletRequest(request.number, request.of, request.accounts.length, sol(request.netLamports), burning) : '';
      set({ stage, request: request ? { ...request, text } : null });
    });
    const runs: RunReport[] = [];
    const kept = new Map<Mint, string>();
    const confirmed = new Set<string>();
    const gone = (item: BurnItem) => [...item.accounts.keys()].every((a) => confirmed.has(a));
    const record = (report: RunReport) => {
      runs.push(report);
      for (const t of report.transactions) if (t.outcome === 'confirmed') for (const a of t.accounts) confirmed.add(a);
    };
    let why: string = BURN_TEXT.done;
    try {
      if (review.closeFirst) {
        record(await deps.executor.run(viewed, { only: new Set(review.closeFirst.accounts) }));
        if (runs[0]!.stage !== 'done') why = `${BURN_TEXT.closesUnfinished} ${runs[0]!.explanation}`;
      }
      let waiting: readonly BurnItem[] = why === BURN_TEXT.done ? review.items : [];
      burning = true;
      for (let attempt = 1; attempt <= ATTEMPTS && waiting.length > 0; attempt += 1) {
        why = BURN_TEXT.done;
        // Gated now, and again after a lapse: an approval is never carried from one attempt to the next.
        let verdicts: ReadonlyMap<Mint, GateVerdict>;
        try {
          verdicts = await gate.check(waiting.map((i) => i.mint));
        } catch (error) {
          if (!(error instanceof ReadError)) throw error;
          // What was closed before this is still reported.
          why = RUN_TEXT.noNetwork;
          break;
        }
        replaceRows(verdicts);
        // Gone while the empties closed or the gate ran: kept evidence does not carry a burn through.
        if (off()) {
          why = FALLBACK_TEXT.burnOff;
          for (const item of waiting) kept.set(item.mint, FALLBACK_TEXT.burnOff);
          break;
        }
        const approvals: GateApproved[] = [];
        const ready: BurnItem[] = [];
        for (const item of waiting) {
          const covered = stillCovers(item, verdicts.get(item.mint));
          if ('reason' in covered) kept.set(item.mint, covered.reason);
          else {
            approvals.push(...covered.approvals);
            ready.push(item);
          }
        }
        // The consent is judged against the new approvals: a value that now calls for typing, or another symbol, is refused here.
        const consent = grantConsent({ approvals, ticked: review.items.map((i) => i.mint), held: symbols, typed });
        for (const mint of consent.refused) kept.set(mint, BURN_TEXT.changed);
        const burns: readonly ConsentedBurn[] = consent.burns;
        if (burns.length === 0) break;
        const report = await deps.executor.run(viewed, { burns, only: new Set(burns.map((b) => b.approval.account as string)) });
        record(report);
        waiting = ready.filter((i) => !gone(i) && !consent.refused.includes(i.mint));
        if (waiting.length === 0) break;
        // The closes done first (or an earlier attempt) went out: a refusal now must not say nothing was sent.
        const sentBefore = runs.slice(0, -1).some((r) => r.transactions.some((t) => t.signature !== null));
        why = sentBefore ? afterSomeWasSent(report.explanation) : report.explanation;
        if (!report.lapsed || attempt === ATTEMPTS) {
          for (const item of waiting) kept.set(item.mint, report.leftOut.find((l) => item.accounts.has(l.account))?.reason ?? why);
          break;
        }
      }
      const burned = review.items.filter(gone).map((i) => i.mint);
      const sentBurn = runs.some((r) => r.transactions.some((t) => t.purpose === 'burn-close' && t.signature !== null));
      const signed = runs.some((r) => r.transactions.some((t) => t.signature !== null));
      const kind: BurnResult['kind'] = burned.length === review.items.length ? 'done' : burned.length > 0 ? 'partial' : sentBurn ? 'failed' : 'nothing-burned';
      // "Nothing to take back here" is the executor's word for a run with nothing left to do: said of a refused burn it misleads,
      // and each token's own reason is listed.
      const said = why === BURN_TEXT.done || why.startsWith(RUN_TEXT.nothingToDo) ? null : why;
      const explanation = kind === 'done' ? BURN_TEXT.done : (said ?? (kind === 'partial' ? BURN_TEXT.partly : BURN_TEXT.nothingBurned));
      const result: BurnResult = { kind, explanation, burned, kept: [...kept].map(([mint, reason]) => ({ mint, reason })), mismatched: [], receipt: signed ? await deps.executor.receipt(viewed.address) : null };
      set({ phase: 'finished', stage: runs.at(-1)?.stage ?? 'idle', request: null, result, rows: state.rows.map((r) => (burned.includes(r.mint) ? { ...r, state: 'burned', ticked: false, text: null } : { ...r, ticked: false })) });
      return result;
    } catch (error) {
      set({ phase: 'choosing', stage: 'idle', request: null });
      throw error;
    } finally {
      unsubscribe();
    }
  }

  return {
    getState: () => state,
    subscribe(listener: (s: BurnState) => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    open: start,
    check,
    tick,
    tickEmpties,
    review,
    confirm,
  };
}

export type BurnController = ReturnType<typeof createBurnController>;
