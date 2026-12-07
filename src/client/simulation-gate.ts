// R1.5: the simulation gate (planning/R15_DESIGN.md). It prepares the next wave of transactions a wallet may be asked to sign:
// read the wallet, plan, see that the fees can be paid, simulate and verify each one. A failure is mapped to the accounts it means,
// the wallet is read again and the plan built again without them, at most twice. Nothing it returns as `ready` has failed any
// check; nothing here signs or sends. Sentences are provisional copy.
import { planBatchesInSteps, type BatchPlan, type PlannedTransaction, type PlanProgress } from '@core/batch-planner';
import { analyzeAccount } from '@core/closability';
import { BATCH, RENT_SYSVAR, UPSTREAM } from '@core/constants';
import { backoffMs } from '@core/flow';
import { covers, fundingFor, walletRentMinimum } from '@core/funding';
import { madeByConsent, type ConsentedBurn } from '@core/consent';
import type { Clock, Random, Sleep } from '@core/io';
import { fromBaseUnits, tryParseU64 } from '@core/money';
import { blameOf, refusalSentence } from '@core/simulation-failure';
import { accountStateFromRaw, base58Of32Bytes, fromBase64 } from '@core/solana';
import type { WalletReading } from '@core/wallet-reading';

import { ReadError, readWallet, type RpcCall } from './account-reader';
import { checkTransaction, priorityEstimate, readRows, writableOf, type CheckedTransaction, type Rows } from './plan-check';
import { RENT_STAYS } from '@core/copy/accounts';
import { ALREADY_CLOSED, needsSol, PLAN_NOTICE, REFUSAL_TEXT, RUN_TEXT, STOPPED_TEXT } from '@core/copy/run';

export interface LeftOut {
  readonly account: string;
  readonly reason: string;
}

export type StopCause = 'kept-failing' | 'mismatch' | 'unexpected' | 'network';

interface Common {
  /** Accounts this run no longer plans, with why. Pass them back in on the next call of the same run. */
  readonly leftOut: readonly LeftOut[];
  readonly rebuilds: number;
}

export type GateResult =
  /** Sign these, in this order; when all have confirmed, ask again. */
  | (Common & { readonly kind: 'ready'; readonly plan: BatchPlan; readonly wave: readonly CheckedTransaction[]; readonly bootstrap: boolean; readonly notices: readonly string[] })
  | (Common & { readonly kind: 'needs-sol'; readonly shortfallLamports: bigint; readonly explanation: string })
  | (Common & { readonly kind: 'nothing-to-do'; readonly plan: BatchPlan })
  | (Common & { readonly kind: 'stopped'; readonly cause: StopCause; readonly explanation: string; readonly detail: string });

export interface GateDeps {
  readonly rpc: RpcCall;
  readonly clock: Clock;
  readonly sleep: Sleep;
  readonly random: Random;
  /** A turn for the page between planning steps. */
  readonly pause: () => Promise<void>;
}

export interface GateOptions {
  readonly burns?: readonly ConsentedBurn[];
  /** The accounts that may be planned, chosen from each new reading (R4.1); all of them when absent. */
  readonly only?: (reading: WalletReading) => ReadonlySet<string>;
  readonly leftOut?: readonly LeftOut[];
  /** What is left of the run's re-plans (SPEC 9 (3): two in all). */
  readonly rebuildsAllowed?: number;
  readonly onProgress?: (progress: PlanProgress) => void;
  /** Told when it starts reading and planning, and when it starts simulating. */
  readonly onStage?: (stage: 'planning' | 'simulating') => void;
}

const STOPPED: Record<StopCause, string> = STOPPED_TEXT;

const TRANSIENT_API: ReadonlySet<string> = new Set(['rate_limited', 'upstream_unavailable', 'upstream_timeout']);
/** JSON-RPC codes for a node that is behind: unhealthy, and "minimum context slot not reached". */
const NODE_BEHIND: ReadonlySet<number> = new Set([-32005, -32016]);
const isTransient = (e: ReadError): boolean => e.code === 'network' || (e.code === 'api_error' && (TRANSIENT_API.has(e.apiCode ?? '') || (e.apiCode === 'rpc_error' && NODE_BEHIND.has(e.rpcCode ?? 0))));

/** Retries what may pass on its own (SPEC 9 (9)), honouring `retry-after`; everything else is thrown at once. */
export function withRetries(rpc: RpcCall, io: { readonly sleep: Sleep; readonly random: Random }): RpcCall {
  const { maxAttempts, baseMs, capMs } = UPSTREAM.helius;
  return async (body) => {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await rpc(body);
      } catch (error) {
        if (!(error instanceof ReadError) || !isTransient(error) || attempt >= maxAttempts) throw error;
        await io.sleep(error.retryAfterMs === undefined ? backoffMs({ attempt, baseMs, capMs, jitter: UPSTREAM.jitter, random: io.random }) : Math.min(error.retryAfterMs, capMs));
      }
    }
  };
}

const sol = (lamports: bigint): string => fromBaseUnits(lamports, 9).toFixed();

interface Blamed {
  readonly account: string;
  readonly code: number | string;
}

/** What the new read says about a blamed account, if it explains the failure; else what the error said. */
function reasonFor(blamed: Blamed, reading: WalletReading | null): string {
  const account = reading?.accounts.find((a) => a.address === blamed.account);
  if (reading !== null && account === undefined) return ALREADY_CLOSED;
  const analysis = account ? analyzeAccount(account) : null;
  return analysis && (analysis.closability.kind === 'blocked' || analysis.closability.kind === 'keep') ? analysis.explanation : `${refusalSentence(blamed.code)} ${RENT_STAYS}`;
}

/**
 * The newest look at what a wave writes, taken just before simulating: a planned account that has gone, or whose balance is not the
 * one it was planned with, is left out before it goes any further (R4.3). Only what a balance shows; the rest is the simulation's.
 */
function movedSince(wave: readonly PlannedTransaction[], rows: Rows): { readonly account: string; readonly reason: string }[] {
  return wave.flatMap((t) =>
    t.accounts.flatMap((a) => {
      const row = rows.get(a.address);
      if (!row) return [{ account: a.address as string, reason: ALREADY_CLOSED }];
      const token = accountStateFromRaw({ address: a.address, lamports: 0n, owner: row.owner, data: fromBase64(row.data[0]), decodeAddress: base58Of32Bytes }).token;
      if (token && token.amount === a.amount) return [];
      const said = a.amount === 0n && token && token.amount > 0n ? REFUSAL_TEXT.holdsTokens : REFUSAL_TEXT.changed;
      // For a burn the approval no longer matches: it is gated again, as after a lapse.
      return [{ account: a.address as string, reason: t.purpose === 'burn-close' ? RUN_TEXT.checkLapsed : `${said} ${RENT_STAYS}` }];
    }),
  );
}

export async function prepareNextWave(owner: string, deps: GateDeps, options: GateOptions = {}): Promise<GateResult> {
  const rpc = withRetries(deps.rpc, deps);
  const allowed = options.rebuildsAllowed ?? BATCH.maxReplansPerRun;
  const leftOut = new Map((options.leftOut ?? []).map((l) => [l.account, l.reason]));
  let blamed: Blamed[] = [];
  let mismatched = false;
  let rebuilds = 0;
  const common = (): Common => ({ leftOut: [...leftOut].map(([account, reason]) => ({ account, reason })), rebuilds });
  const stop = (cause: StopCause, detail: string): GateResult => ({ kind: 'stopped', cause, explanation: STOPPED[cause], detail, ...common() });

  try {
    for (;;) {
      options.onStage?.('planning');
      const reading = await readWallet(owner, { rpc, clock: deps.clock, pause: deps.pause });
      for (const b of blamed) leftOut.set(b.account, reasonFor(b, reading));
      blamed = [];
      const estimate = await priorityEstimate(rpc, [owner, ...reading.accounts.slice(0, 19).map((a) => a.address)]);
      const plan = await planBatchesInSteps(
        { reading, burns: options.burns ?? [], nowMs: deps.clock.now(), priorityEstimate: estimate, leaveOut: new Set(leftOut.keys()), ...(options.only ? { only: options.only(reading) } : {}) },
        { pause: deps.pause, ...(options.onProgress ? { onProgress: options.onProgress } : {}) },
      );
      // A burn that was asked for and is not planned is said, never dropped in silence: the approval lapsed or the account moved.
      const asked = new Set((options.burns ?? []).filter(madeByConsent).map((b) => b.approval.account as string));
      for (const e of plan.excluded) if (e.reason === 'burn-not-approved' && asked.has(e.account)) leftOut.set(e.account, RUN_TEXT.checkLapsed);
      const wave = plan.waves[0];
      if (!wave) return { kind: 'nothing-to-do', plan, ...common() };

      const rows = await readRows(rpc, [...writableOf(wave), RENT_SYSVAR]);
      const moved = movedSince(wave, rows);
      if (moved.length > 0) {
        // Planned again without them. Not counted as a re-plan: nothing was refused, and each pass leaves more out.
        for (const m of moved) leftOut.set(m.account, m.reason);
        continue;
      }
      const sysvar = rows.get(RENT_SYSVAR);
      const rentMinimum = sysvar ? walletRentMinimum(fromBase64(sysvar.data[0])) : null;
      const walletRow = rows.get(owner);
      const balance = walletRow ? tryParseU64(walletRow.lamports ?? '') : 0n;
      if (rentMinimum === null || balance === undefined) return stop('unexpected', 'the rent or the balance could not be read');
      const funds = fundingFor(wave, balance, rentMinimum);
      if (funds.kind === 'needs-sol') {
        const explanation = needsSol(sol(funds.shortfallLamports), sol(funds.feeLamports), sol(funds.rentMinimumLamports));
        return { kind: 'needs-sol', shortfallLamports: funds.shortfallLamports, explanation, ...common() };
      }

      options.onStage?.('simulating');
      const checked: CheckedTransaction[] = [];
      // A transaction sent without a priority fee stays without one, also if its compute limit has to be raised.
      for (const t of funds.kind === 'bootstrap' ? [funds.transaction] : wave) checked.push(await checkTransaction(rpc, t, t.microLamportsPerUnit === 0n ? null : estimate, rows));
      const failed = checked.filter((c) => c.failure !== null);
      if (failed.length === 0) {
        if (funds.kind !== 'bootstrap') return { kind: 'ready', plan, wave: checked, bootstrap: false, notices: plan.notices, ...common() };
        // The order is only right if what the first one leaves behind pays for any of the others.
        const after = checked[0]?.walletAfter ?? 0n;
        if (!plan.waves.flat().every((t) => covers(after, t.maxFeeLamports, rentMinimum))) return stop('unexpected', 'the first transaction would not pay for the rest');
        const slower = funds.transaction.microLamportsPerUnit === 0n && funds.transaction.slower;
        return { kind: 'ready', plan, wave: checked, bootstrap: true, notices: [PLAN_NOTICE.bootstrap, ...(slower ? [PLAN_NOTICE.firstWithoutPriority] : plan.notices)], ...common() };
      }

      for (const { transaction, failure } of failed) {
        if (failure === null) continue;
        if (failure.kind === 'verification') {
          // Nobody to blame: a lagging node, or something we do not understand. One more read decides which.
          if (mismatched) return stop('mismatch', failure.detail);
          continue;
        }
        if (failure.kind === 'compute-limit') return stop('unexpected', failure.detail);
        const blame = blameOf(failure.programError, transaction.instructions);
        if (blame.kind === 'unexpected') return stop('unexpected', failure.detail);
        // A fee payer that cannot pay after the funds rule said it could: its balance moved, so read again.
        if (blame.kind === 'accounts') blamed.push(...blame.accounts.map((account) => ({ account, code: blame.code })));
      }
      mismatched ||= failed.some((c) => c.failure?.kind === 'verification');
      if (rebuilds >= allowed) {
        for (const b of blamed) leftOut.set(b.account, reasonFor(b, null));
        return stop('kept-failing', failed.map((c) => c.failure?.detail).join(' '));
      }
      rebuilds += 1;
    }
  } catch (error) {
    if (error instanceof ReadError) return stop(isTransient(error) ? 'network' : 'unexpected', error.apiCode ?? error.code);
    throw error;
  }
}
