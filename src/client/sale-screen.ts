// Selling one token as a sheet has it (APP_PLAN.md step 5, SPEC 4.6): the sale controller's reviews and confirmations held in one
// state a screen can draw. It decides nothing the controller does not: every review is the controller's own, never rebuilt here;
// each new review object starts with both second confirmations unticked; a review past its time is not signed; one confirm only.
import type { Clock } from '@core/io';
import { SLIPPAGE_BPS } from '@core/constants';

import type { Executor, RunStage } from './executor';
import { reviewExpiresAt, type SaleController, type SaleRequest, type SaleResult, type SaleReview, type SaleReviewResult, type SaleStage } from './sale-controller';
import type { ViewedWallet } from './wallet/session';

export type Slippage = (typeof SLIPPAGE_BPS.options)[number];

/** What the sale came to once a wallet may have been asked: `review-again` is a new review, not an end. */
export type SaleEnd = Exclude<SaleResult, { readonly kind: 'review-again' }>;

export interface SaleScreenState {
  /** `failed`: something unexpected stopped it, and it could not be said what. */
  readonly phase: 'idle' | 'preparing' | 'review' | 'running' | 'finished' | 'refused' | 'failed';
  readonly slippageBps: Slippage;
  /** While a review is made: what it is waiting for. */
  readonly progress: SaleStage | null;
  readonly review: SaleReview | null;
  /** The second confirmations given for this review object, and for no other. */
  readonly accepted: { readonly impact: boolean; readonly moved: boolean };
  /** The review is past the time it may be signed in: it is not, and a new one is asked for. */
  readonly expired: boolean;
  /** Why this review stands where another was (it grew too old to sign). */
  readonly notice: string | null;
  readonly refused: Extract<SaleReviewResult, { readonly kind: 'not-offered' | 'not-sold' }> | null;
  readonly stage: RunStage;
  readonly result: SaleEnd | null;
}

export interface SaleScreenDeps {
  readonly controller: Pick<SaleController, 'review' | 'confirm'>;
  readonly executor: Pick<Executor, 'subscribe'>;
  readonly clock: Clock;
  /** Runs `act` once after `ms`; returns what cancels it. */
  readonly timer: (act: () => void, ms: number) => () => void;
}

const FIRST: SaleScreenState = { phase: 'idle', slippageBps: SLIPPAGE_BPS.default, progress: null, review: null, accepted: { impact: false, moved: false }, expired: false, notice: null, refused: null, stage: 'idle', result: null };

export function createSaleScreen(deps: SaleScreenDeps) {
  const listeners = new Set<(state: SaleScreenState) => void>();
  let state = FIRST;
  let viewed: ViewedWallet | null = null;
  let asked: SaleRequest | null = null;
  /** What the reader was last shown for this sale: the next review is measured against it (price moved). */
  let seen: SaleRequest['rowQuote'] = null;
  let cancelTimer: (() => void) | null = null;
  /** Which review-making is the latest: a slower earlier one never replaces a later one. */
  let generation = 0;

  const set = (next: Partial<SaleScreenState>) => {
    state = { ...state, ...next };
    for (const listener of listeners) listener(state);
  };
  const stopTimer = () => {
    cancelTimer?.();
    cancelTimer = null;
  };
  const busy = () => state.phase === 'preparing' || state.phase === 'running';

  /** A new review object: nothing was ticked for it, and its own time runs from its own quote. */
  function show(review: SaleReview, notice: string | null) {
    stopTimer();
    seen = { amount: review.amount, outLamports: review.expectedLamports };
    const left = reviewExpiresAt(review) - deps.clock.now();
    set({ phase: 'review', review, accepted: { impact: false, moved: false }, expired: left <= 0, notice, refused: null, progress: null, result: null });
    if (left > 0) cancelTimer = deps.timer(() => set({ expired: true }), left);
  }

  async function make(): Promise<void> {
    if (!viewed || !asked) return;
    const mine = ++generation;
    stopTimer();
    set({ phase: 'preparing', progress: { step: 'account', attempt: 1 }, review: null, accepted: { impact: false, moved: false }, expired: false, notice: null, refused: null, result: null });
    try {
      const answer = await deps.controller.review(viewed, { ...asked, slippageBps: state.slippageBps, rowQuote: seen });
      if (mine !== generation) return;
      if (answer.kind === 'review') show(answer.review, null);
      else set({ phase: 'refused', progress: null, refused: answer });
    } catch {
      if (mine === generation) set({ phase: 'failed', progress: null });
    }
  }

  return {
    getState: () => state,
    subscribe(listener: (state: SaleScreenState) => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },

    /** Starts a sale of this holding and makes its first review. Nothing is signed. */
    open(wallet: ViewedWallet, request: SaleRequest): Promise<void> {
      if (busy()) return Promise.resolve();
      viewed = wallet;
      asked = request;
      seen = request.rowQuote;
      stopTimer();
      state = { ...FIRST, slippageBps: request.slippageBps ?? SLIPPAGE_BPS.default };
      return make();
    },

    /** Another slippage is another quote and another transaction: a new review, measured against what was last shown. */
    setSlippage(slippageBps: Slippage): Promise<void> {
      if (busy() || state.phase === 'idle' || state.phase === 'finished' || slippageBps === state.slippageBps) return Promise.resolve();
      set({ slippageBps });
      return make();
    },

    /** The second confirmations: only those the review calls for, only while it is the one on screen. */
    accept(which: 'impact' | 'moved', on: boolean) {
      const { review } = state;
      if (state.phase !== 'review' || !review || state.expired) return;
      if ((which === 'impact' ? review.confirmImpact : review.confirmMoved) === null) return;
      set({ accepted: { ...state.accepted, [which]: on } });
    },

    /** A new review, from new answers: after it grew old, or after a refusal that may pass. */
    renew(): Promise<void> {
      return busy() ? Promise.resolve() : make();
    },

    /** Signs exactly the review on screen: once, and never an expired one or one whose confirmations are not given. */
    async confirm(): Promise<void> {
      const { review, accepted } = state;
      if (!viewed || state.phase !== 'review' || !review) return;
      if (state.expired) return void (await make());
      if ((review.confirmImpact !== null && !accepted.impact) || (review.confirmMoved !== null && !accepted.moved)) return;
      stopTimer();
      // Before anything is awaited, so that a second press finds nothing to confirm.
      const mine = ++generation;
      set({ phase: 'running', stage: 'idle', progress: null, notice: null });
      const unsubscribe = deps.executor.subscribe(({ stage }) => stage !== 'idle' && set({ stage, progress: null }));
      try {
        const answer = await deps.controller.confirm(viewed, review, accepted, (progress) => set({ progress }));
        if (mine !== generation) return;
        if (answer.kind === 'review-again') show(answer.review, answer.explanation);
        else set({ phase: 'finished', progress: null, result: answer, stage: state.stage });
      } catch {
        set({ phase: 'failed', progress: null });
      } finally {
        unsubscribe();
      }
    },

    /** The reader is done: the sheet is put away and nothing of this sale stays on screen. */
    reset() {
      if (state.phase === 'running' || state.phase === 'preparing') return;
      stopTimer();
      generation += 1;
      viewed = null;
      asked = null;
      seen = null;
      state = FIRST;
      for (const listener of listeners) listener(state);
    },

    /** A sale is under way, or something of it may still land: the page is not to be left. */
    unsettled: (): boolean => state.phase === 'running' || (state.result?.receipt?.transactions.some((t) => t.outcome === 'unresolved' || t.outcome === 'held') ?? false),
  };
}

export type SaleScreen = ReturnType<typeof createSaleScreen>;
