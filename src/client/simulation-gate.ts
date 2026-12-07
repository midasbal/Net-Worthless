// R1.5: the simulation gate (planning/R15_DESIGN.md). It prepares the next wave of transactions a wallet may be asked to sign:
// read the wallet, plan, see that the fees can be paid, simulate and verify each one. A failure is mapped to the accounts it means,
// the wallet is read again and the plan built again without them, at most twice. Nothing it returns as `ready` has failed any
// check; nothing here signs or sends. Sentences are provisional copy.
import { planBatchesInSteps, type BatchPlan, type PlanProgress } from '@core/batch-planner';
import { analyzeAccount } from '@core/closability';
import { BATCH, RENT_SYSVAR, UPSTREAM } from '@core/constants';
import { backoffMs } from '@core/flow';
import { covers, fundingFor, walletRentMinimum } from '@core/funding';
import type { GateApproved } from '@core/gate';
import type { Clock, Random, Sleep } from '@core/io';
import { fromBaseUnits, tryParseU64 } from '@core/money';
import { blameOf, refusalSentence } from '@core/simulation-failure';
import { fromBase64 } from '@core/solana';
import type { WalletReading } from '@core/wallet-reading';

import { ReadError, readWallet, type RpcCall } from './account-reader';
import { checkTransaction, priorityEstimate, readRows, writableOf, type CheckedTransaction } from './plan-check';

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
  readonly burns?: readonly GateApproved[];
  readonly leftOut?: readonly LeftOut[];
  /** What is left of the run's re-plans (SPEC 9 (3): two in all). */
  readonly rebuildsAllowed?: number;
  readonly onProgress?: (progress: PlanProgress) => void;
  /** Told when it starts reading and planning, and when it starts simulating. */
  readonly onStage?: (stage: 'planning' | 'simulating') => void;
}

const STOPPED: Record<StopCause, string> = {
  'kept-failing': 'The wallet kept changing, or the network kept refusing, so nothing was prepared. Read the wallet again in a moment.',
  mismatch: 'A simulated transaction did not do exactly what was planned, so nothing is offered for signing.',
  unexpected: 'The network answered in a way this app does not expect, so nothing is offered for signing.',
  network: 'The network could not be reached. Try again in a moment.',
};
const BOOTSTRAP_NOTICE = 'This wallet has little SOL, so one transaction goes first. The rent it returns pays for the rest, which are prepared after it confirms.';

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
  if (reading !== null && account === undefined) return 'It was already closed.';
  const analysis = account ? analyzeAccount(account) : null;
  return analysis && (analysis.closability.kind === 'blocked' || analysis.closability.kind === 'keep') ? analysis.explanation : `${refusalSentence(blamed.code)} Its rent stays in the account.`;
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
        { reading, burns: options.burns ?? [], priorityEstimate: estimate, leaveOut: new Set(leftOut.keys()) },
        { pause: deps.pause, ...(options.onProgress ? { onProgress: options.onProgress } : {}) },
      );
      const wave = plan.waves[0];
      if (!wave) return { kind: 'nothing-to-do', plan, ...common() };

      const rows = await readRows(rpc, [...writableOf(wave), RENT_SYSVAR]);
      const sysvar = rows.get(RENT_SYSVAR);
      const rentMinimum = sysvar ? walletRentMinimum(fromBase64(sysvar.data[0])) : null;
      const walletRow = rows.get(owner);
      const balance = walletRow ? tryParseU64(walletRow.lamports ?? '') : 0n;
      if (rentMinimum === null || balance === undefined) return stop('unexpected', 'the rent or the balance could not be read');
      const funds = fundingFor(wave, balance, rentMinimum);
      if (funds.kind === 'needs-sol') {
        const explanation = `Add at least ${sol(funds.shortfallLamports)} SOL to this wallet. The first transaction costs ${sol(funds.feeLamports)} SOL, and the network requires a wallet that pays a fee to keep at least ${sol(funds.rentMinimumLamports)} SOL. The rent you get back covers everything after that.`;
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
        return { kind: 'ready', plan, wave: checked, bootstrap: true, notices: [BOOTSTRAP_NOTICE, ...(slower ? ['The first transaction carries no priority fee and may take longer to land.'] : plan.notices)], ...common() };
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
