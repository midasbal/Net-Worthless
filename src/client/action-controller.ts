// R4.1: the action controller (planning/R41_DESIGN.md). Headless: the screen subscribes and shows. Two steps for the user.
// `prepare` reads the wallet, takes the empty accounts that classification offers, and plans, checks and simulates them; `confirm`
// runs the executor, which signs, sends, confirms and reports. What the user agreed to is a list of accounts: nothing outside it is
// ever planned. Nothing here signs or sends by itself.
import { classify, type Classification } from '@core/classify';
import { analyzeAccount } from '@core/closability';
import { PRIORITY_FEE_CAP_LAMPORTS } from '@core/constants';
import { CLOSE_TEXT } from '@core/copy/actions';
import { RUN_TEXT } from '@core/copy/run';
import { MAY_NOT_ACT } from '@core/copy/wallet';
import { fromBaseUnits } from '@core/money';
import type { Receipt } from '@core/receipt';
import { BASE_FEE_LAMPORTS_PER_SIGNATURE } from '@core/solana';

import { requestsFor, type Executor, type ResumeReport, type RunReport, type RunStage, type WalletRequest } from './executor';
import { prepareNextWave, type GateDeps, type GateResult, type LeftOut } from './simulation-gate';
import type { Permission, ViewedWallet, WalletSession } from './wallet/session';

/** Everything the user is shown before confirming. */
export interface Review {
  readonly owner: string;
  /** What `confirm` may close, and nothing else. */
  readonly accounts: readonly string[];
  readonly transactions: number;
  readonly walletRequests: number;
  /** The lamports the accounts hold, which all go to the wallet. */
  readonly rentLamports: bigint;
  /** The fees of the transactions as planned, and the most they can be after a wallet has raised them. */
  readonly feeLamports: bigint;
  readonly maxFeeLamports: bigint;
  readonly netLamports: bigint;
  /** Empty and unreadable accounts that stay, each with why. */
  readonly leftOut: readonly LeftOut[];
  /** Whether the connected wallet may confirm: the button is offered only if it may. */
  readonly permission: Permission;
  readonly button: string;
  readonly lines: readonly string[];
}

export type ReviewResult =
  | { readonly kind: 'offer'; readonly review: Review }
  /** `nothing`: there is nothing to take back. `cannot`: there may be, but nothing is offered for signing now. */
  | { readonly kind: 'nothing' | 'cannot'; readonly explanation: string; readonly leftOut: readonly LeftOut[] };

export interface ActionResult {
  /** `nothing-sent`: the chain is as it was. `failed`: something was sent and nothing is known to have gone through. */
  readonly kind: 'done' | 'partial' | 'failed' | 'nothing-sent';
  readonly explanation: string;
  readonly run: RunReport | null;
  /** From the chain's own records; null when nothing was signed. */
  readonly receipt: Receipt | null;
}

export interface ControllerState {
  readonly phase: 'idle' | 'preparing' | 'review' | 'running' | 'finished';
  readonly stage: RunStage;
  /** The wallet request that is open or being sent, with its sentence. */
  readonly request: (WalletRequest & { readonly text: string }) | null;
  readonly result: ActionResult | null;
}

export interface ControllerDeps extends GateDeps {
  readonly executor: Pick<Executor, 'run' | 'resume' | 'receipt' | 'subscribe' | 'heldAccounts'>;
  readonly session: Pick<WalletSession, 'mayAct'>;
}

const sol = (lamports: bigint): string => fromBaseUnits(lamports, 9).toFixed();
const EMPTY = new Map<string, never>();

/** The accounts classification calls empty (SPEC 7): market data and quotes play no part in closing. */
const empties = (classification: Classification): ReadonlySet<string> => new Set(classification.empty.map((a) => a.address as string));

function leftOutOf(classification: Classification | null, gate: GateResult): LeftOut[] {
  const reasons = new Map<string, string>();
  for (const a of classification ? [...classification.blocked, ...classification.empty] : []) {
    const { closability, explanation } = analyzeAccount(a);
    if (closability.kind !== 'close') reasons.set(a.address, explanation);
  }
  if (gate.kind === 'ready' || gate.kind === 'nothing-to-do') {
    for (const e of gate.plan.excluded) {
      if (e.reason === 'costs-more-than-it-returns') reasons.set(e.account, CLOSE_TEXT.costsMore);
      else if (e.reason === 'wallet-not-signable' && classification && empties(classification).has(e.account)) reasons.set(e.account, MAY_NOT_ACT.programOwned);
    }
  }
  for (const l of gate.leftOut) reasons.set(l.account, l.reason);
  return [...reasons].map(([account, reason]) => ({ account, reason }));
}

function reviewOf(owner: string, gate: Extract<GateResult, { kind: 'ready' }>, leftOut: readonly LeftOut[], permission: Permission): Review {
  const { plan } = gate;
  const accounts = plan.closes.flatMap((t) => t.accounts);
  const { transactions, rentLamports, feeLamports, netLamports } = plan.totals;
  const maxFeeLamports = BigInt(transactions) * (BASE_FEE_LAMPORTS_PER_SIGNATURE + BigInt(PRIORITY_FEE_CAP_LAMPORTS.closeOrBurn));
  const walletRequests = requestsFor(plan, gate.bootstrap);
  // The account's own sentence where closing it first releases fees a token kept back (A1).
  const released = accounts.flatMap((a) => {
    const { closability, explanation } = analyzeAccount(a);
    return closability.kind === 'close' && closability.harvest ? [explanation] : [];
  });
  const approvals = accounts.filter((a) => a.delegate !== null && a.delegatedAmount !== null && a.delegatedAmount > 0n).length;
  const lines = [
    CLOSE_TEXT.returned(sol(rentLamports)),
    CLOSE_TEXT.fees(sol(feeLamports), sol(maxFeeLamports)),
    CLOSE_TEXT.requests(transactions, walletRequests),
    ...(walletRequests > 1 ? [CLOSE_TEXT.checkedLater] : []),
    ...[...new Set(released)].map((why) => CLOSE_TEXT.released(released.filter((r) => r === why).length, why)),
    // Closing an account ends an approval it carried: said, as a fact about the close.
    ...(approvals > 0 ? [CLOSE_TEXT.approval(approvals)] : []),
    ...gate.notices,
  ];
  return Object.freeze({
    owner,
    accounts: Object.freeze(accounts.map((a) => a.address as string)),
    transactions,
    walletRequests,
    rentLamports,
    feeLamports,
    maxFeeLamports,
    netLamports,
    leftOut,
    permission,
    button: CLOSE_TEXT.button(sol(netLamports), accounts.length),
    lines,
  });
}

/** Close the empty accounts (SPEC 4.4): the safe step, in which nothing is sold or burned. */
export function createCloseController(deps: ControllerDeps) {
  const listeners = new Set<(state: ControllerState) => void>();
  let state: ControllerState = { phase: 'idle', stage: 'idle', request: null, result: null };
  /** The one review that may be confirmed. */
  let latest: { readonly review: Review; readonly viewed: ViewedWallet } | null = null;
  const set = (next: Partial<ControllerState>) => {
    state = { ...state, ...next };
    for (const listener of listeners) listener(state);
  };
  const idleOrThrow = () => {
    if (state.phase === 'preparing' || state.phase === 'running') throw new Error('the controller is busy');
  };
  const nothingSent = (explanation: string, run: RunReport | null = null): ActionResult => ({ kind: 'nothing-sent', explanation, run, receipt: null });

  /** `only`: the accounts asked for (the one a sale emptied, those that would pay for a sale); every empty account when absent. */
  async function prepare(viewed: ViewedWallet, options: { readonly only?: readonly string[] } = {}): Promise<ReviewResult> {
    idleOrThrow();
    latest = null;
    set({ phase: 'preparing', stage: 'planning', request: null, result: null });
    try {
      const held = await deps.executor.heldAccounts(viewed.address);
      let classification: Classification | null = null;
      const gate = await prepareNextWave(viewed.address, deps, {
        only: (reading) => {
          const offered = empties((classification = classify(reading.accounts, EMPTY, EMPTY)));
          return options.only ? new Set(options.only.filter((a) => offered.has(a))) : offered;
        },
        leftOut: held.map((account) => ({ account, reason: RUN_TEXT.heldReason })),
        onStage: (stage) => set({ stage }),
      });
      const leftOut = leftOutOf(classification, gate).filter((l) => !options.only || options.only.includes(l.account));
      if (gate.kind === 'ready') {
        latest = { review: reviewOf(viewed.address, gate, leftOut, deps.session.mayAct(viewed)), viewed };
        set({ phase: 'review', stage: 'idle' });
        return { kind: 'offer', review: latest.review };
      }
      set({ phase: 'idle', stage: 'idle' });
      if (gate.kind === 'nothing-to-do') return { kind: 'nothing', explanation: held.length > 0 ? RUN_TEXT.waitingOnEarlier : RUN_TEXT.nothingToDo, leftOut };
      return { kind: 'cannot', explanation: gate.explanation, leftOut };
    } catch (error) {
      set({ phase: 'idle', stage: 'idle' });
      throw error;
    }
  }

  /** Closes exactly what `review` lists, or less. The wallet's own request is the confirmation of each wave. */
  async function confirm(review: Review): Promise<ActionResult> {
    idleOrThrow();
    if (!latest || latest.review !== review) return nothingSent(CLOSE_TEXT.reviewAgain);
    const { viewed } = latest;
    const permission = deps.session.mayAct(viewed);
    if (!permission.allowed) return nothingSent(permission.explanation);
    latest = null; // once
    set({ phase: 'running', stage: 'planning', request: null, result: null });
    const unsubscribe = deps.executor.subscribe(({ stage, request }) => {
      const text = request ? CLOSE_TEXT.walletRequest(request.number, request.of, request.accounts.length, sol(request.netLamports)) : '';
      set({ stage, request: request ? { ...request, text } : null });
    });
    try {
      const run = await deps.executor.run(viewed, { only: new Set(review.accounts) });
      const signed = run.transactions.some((t) => t.signature !== null);
      const confirmed = run.transactions.some((t) => t.outcome === 'confirmed');
      const result: ActionResult = signed
        ? { kind: run.stage === 'done' ? 'done' : confirmed ? 'partial' : 'failed', explanation: run.explanation, run, receipt: await deps.executor.receipt(viewed.address) }
        : // A wallet's refusal says itself that nothing was sent; a run stopped before the wallet does not. Done without a signature:
          // what was listed had already gone.
          nothingSent(run.stage === 'done' || run.transactions.length > 0 ? run.explanation : `${CLOSE_TEXT.nothingSent} ${run.explanation}`, run);
      set({ phase: 'finished', stage: run.stage, request: null, result });
      return result;
    } catch (error) {
      set({ phase: 'idle', stage: 'idle', request: null });
      throw error;
    } finally {
      unsubscribe();
    }
  }

  return {
    getState: () => state,
    subscribe(listener: (s: ControllerState) => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    prepare,
    confirm,
    /** After a reload: settles what was sent, sends nothing, and says what is left (SPEC 9 (7)). Review again to go on. */
    resume: (owner: string): Promise<ResumeReport | null> => {
      idleOrThrow();
      return deps.executor.resume(owner);
    },
  };
}

export type CloseController = ReturnType<typeof createCloseController>;
