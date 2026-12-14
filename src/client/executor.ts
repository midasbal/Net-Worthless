// R1.7: the execution state machine (planning/R17_DESIGN.md). Headless: the screen subscribes and shows. One signing request per
// wave: gate, blockhash, signature, send, and every transaction settled before anything else is done. It keeps, never breaks,
// three rules: an account is in at most one unresolved transaction; signed bytes go out only while their blockhash is good; nothing
// is signed over an account (or, for a sale, a mint) whose earlier signature is unresolved. Sentences are provisional copy.
import * as z from 'zod/mini';

import type { BatchPlan, PlannedTransaction } from '@core/batch-planner';
import { lastValidHeightOfSigned, mayResend, observe, type Settlement, type SignatureStatus } from '@core/confirmation';
import { API, BATCH, EXECUTION, LIGHTHOUSE, UPSTREAM } from '@core/constants';
import { backoffMs } from '@core/flow';
import { madeByConsent, type ConsentedBurn } from '@core/consent';
import type { Outcome, Receipt, TransactionRecord, TransactionReport } from '@core/receipt';
import { createLedger, isHeld, keysOf, mintKey, resumeCounts, type Pending, type RecordStore, type TabChannel } from '@core/run-record';
import { blameOf, failedInstruction, refusalSentence } from '@core/simulation-failure';
import { accountStateFromRaw, assembleV0, base58Of32Bytes, decodeTransaction, fromBase64, signatureOf, toBase64, type ChainLookupTables, type DecodedInstruction, type Purpose } from '@core/solana';

import { ReadError, readWallet, type RpcCall } from './account-reader';
import { readRows } from './plan-check';
import { readReceipt, type ReceiptDeps } from './receipt-reader';
import { prepareNextWave, withRetries, type GateDeps, type LeftOut } from './simulation-gate';
import type { ViewedWallet, WalletSession } from './wallet/session';
import { OUTCOME_TEXT, RECEIPT_TEXT, RUN_TEXT } from '@core/copy/run';
import { afterSomeWasSent } from '@core/copy/wallet';
import { createReceiptJournal, journalKey } from '@core/receipt-journal';

export type RunStage = 'idle' | 'planning' | 'simulating' | 'awaiting-signature' | 'sending' | 'confirming' | 'done' | 'partial' | 'failed';

export type { Outcome, TransactionReport };

export interface Recent {
  readonly blockhash: string;
  readonly lastValidBlockHeight: number;
}

/** One transaction to be signed and sent. */
export interface Job {
  readonly purpose: Purpose;
  readonly accounts: readonly string[];
  /** For a sale: the token account sold from, its mint, and how much of it. */
  readonly sale?: { readonly mint: string; readonly account: string; readonly rawAmount: bigint };
  /** The unsigned transaction on this blockhash (a sale built elsewhere returns its own bytes and its own blockhash). */
  readonly prepare: (recent: Recent) => Recent & { readonly bytes: Uint8Array };
  /** The `plan` or `sale` that `/api/send` judges it by. */
  readonly terms: Readonly<Record<string, unknown>>;
  /** When the first of its burn approvals lapses (epoch ms): from then the wallet is not asked. */
  readonly expiresAt?: number;
  readonly tables?: ChainLookupTables;
}

export function jobOf(t: PlannedTransaction, burns: readonly ConsentedBurn[] = []): Job {
  const lapses = burns.filter((b) => t.plan.burns.some((x) => x.account === b.approval.account)).map((b) => b.approval.expiresAt);
  return {
    ...(lapses.length > 0 ? { expiresAt: Math.min(...lapses) } : {}),
    purpose: t.purpose,
    accounts: t.plan.closes.map((c) => c.account),
    prepare: (recent) => ({ ...recent, bytes: assembleV0({ feePayer: t.user, blockhash: recent.blockhash, lastValidBlockHeight: BigInt(recent.lastValidBlockHeight), instructions: t.instructions }).bytes }),
    terms: { plan: { closes: t.plan.closes, burns: t.plan.burns.map((b) => ({ account: b.account, mint: b.mint, rawAmount: b.rawAmount.toString(), decimals: b.decimals, program: b.program })), harvests: t.plan.harvests ?? [] } },
  };
}

/** What the wallet is being asked to sign, so the screen can say it while the request is open (R4.1). */
export interface WalletRequest {
  /** This request's number in the run, and how many are expected in all. */
  readonly number: number;
  readonly of: number;
  readonly transactions: number;
  readonly accounts: readonly string[];
  readonly rentLamports: bigint;
  readonly feeLamports: bigint;
  readonly netLamports: bigint;
}

/** How many wallet requests a plan takes: one a wave, and one that goes first for lack of SOL is a request of its own. */
export const requestsFor = (plan: BatchPlan, bootstrap: boolean): number => (bootstrap ? 1 + Math.ceil((plan.totals.transactions - 1) / BATCH.maxTransactionsPerWave) : plan.waves.length);

export interface ExecutorState {
  readonly stage: RunStage;
  /** Set while a run is asking the wallet and sending what it signed. */
  readonly request: WalletRequest | null;
  /** Of the run in progress, or of the last one. */
  readonly transactions: readonly TransactionReport[];
}

export interface RunReport {
  readonly stage: 'done' | 'partial' | 'failed';
  readonly transactions: readonly TransactionReport[];
  readonly leftOut: readonly LeftOut[];
  readonly explanation: string;
  /** A burn approval lapsed or no longer matched before the wallet was asked: gate again, never reuse it. */
  readonly lapsed: boolean;
}

export interface ResumeReport {
  /** Of the accounts the interrupted run had planned. */
  readonly closed: number;
  readonly remaining: number;
  readonly transactions: readonly TransactionReport[];
  readonly explanation: string;
}

export interface ExecutorDeps extends GateDeps {
  readonly session: Pick<WalletSession, 'sign' | 'mayAct'>;
  /** `POST /api/send` (createRpcCall with that path). Never retried by itself: what a failure means is decided here. */
  readonly send: RpcCall;
  readonly storage: RecordStore;
  /** This tab's session storage (browser-store.ts): what a receipt is rebuilt from after a reload. */
  readonly receipts?: RecordStore;
  /** CoinGecko's symbols for the receipt's lines. */
  readonly symbols?: ReceiptDeps['symbols'];
  /** The other tabs of this browser (browser-store.ts); null or absent where the browser has none. */
  readonly channel?: TabChannel | null;
  readonly tabLocks?: TabLocks | null;
}

/** Web Locks: runs `work` while holding `name`, or returns `busy` if another tab holds it. */
export interface TabLocks {
  tryHold<T>(name: string, work: () => Promise<T>, busy: () => Promise<T>): Promise<T>;
}

const SAID: Record<Exclude<Outcome, 'failed' | 'not-signed'>, string> = OUTCOME_TEXT;
/** Answers of our relay that mean it passed nothing on. */
const NOT_FORWARDED: ReadonlySet<string> = new Set(['rejected', 'bad_request', 'payload_too_large', 'unsupported_media_type', 'method_not_allowed', 'cross_origin', 'not_found', 'query_not_allowed']);
/** The preflight's code in a JSON-RPC answer: the node did not forward the transaction. */
const PREFLIGHT_REFUSED = -32002;

const blockhashAnswer = z.object({ value: z.object({ blockhash: z.string(), lastValidBlockHeight: z.number() }) });
const statusAnswer = z.object({ value: z.array(z.nullable(z.object({ err: z.unknown(), confirmationStatus: z.optional(z.nullable(z.enum(['processed', 'confirmed', 'finalized']))), confirmations: z.optional(z.nullable(z.number())) }))) });
const sendAnswer = z.object({ signature: z.string() });

function parse<S extends z.ZodMiniType>(schema: S, value: unknown): z.infer<S> {
  const result = z.safeParse(schema, value);
  if (!result.success) throw new ReadError('bad_answer');
  return result.data;
}

/** One signed transaction while it is being settled. */
interface Item {
  pending: Pending;
  settlement: Settlement;
  outcome: Outcome | null;
  explanation: string;
  /** Absent after a reload: it can be looked for, never sent. */
  readonly body: Readonly<Record<string, unknown>> | null;
  readonly instructions: readonly DecodedInstruction[];
  accepted: boolean;
  maybeSent: boolean;
  preflightRefusals: number;
  throttled: number;
  nextSendAt: number;
  stopSending: boolean;
}

const itemOf = (pending: Pending, body: Item['body'], instructions: Item['instructions']): Item => ({
  pending,
  settlement: { kind: 'pending', expiredSeenAt: pending.expiredSeenAt },
  outcome: null,
  explanation: '',
  body,
  instructions,
  accepted: false,
  maybeSent: false,
  preflightRefusals: 0,
  throttled: 0,
  nextSendAt: 0,
  stopSending: false,
});
const reportOf = (i: Item): TransactionReport => ({ outcome: i.outcome ?? 'unresolved', purpose: i.pending.purpose, accounts: i.pending.accounts, signature: i.pending.signature, explanation: i.explanation });
const unsent = (job: Job, outcome: 'held' | 'not-signed' | 'refused', explanation: string): TransactionReport => ({ outcome, purpose: job.purpose, accounts: job.accounts, signature: null, explanation });

function failureText(error: unknown, instructions: readonly DecodedInstruction[]): string {
  // Indices are those of what was SIGNED: a wallet's assertions may come before our instructions.
  const blame = blameOf(error, instructions);
  const why = failedInstruction(error, instructions)?.programId === LIGHTHOUSE.programId ? RUN_TEXT.walletGuardStopped : blame.kind === 'accounts' ? `${refusalSentence(blame.code)} ` : '';
  return RUN_TEXT.ranAndFailed(why);
}

export function createExecutor(deps: ExecutorDeps) {
  const rpc = withRetries(deps.rpc, deps);
  const listeners = new Set<(state: ExecutorState) => void>();
  let state: ExecutorState = { stage: 'idle', request: null, transactions: [] };
  let busy = false;
  const set = (next: Partial<ExecutorState>) => {
    state = { ...state, ...next };
    for (const listener of listeners) listener(state);
  };

  // Another tab's lock changing is a change the screen should see (maySell).
  const ledger = createLedger(deps.storage, deps.channel ?? null, () => set({}));

  // ---- what this session did, for the receipt -------------------------------------------------------------------------
  interface History {
    /** By signature (unsigned ones by their accounts), the latest word on each. */
    readonly reports: Map<string, TransactionReport>;
    readonly planned: Set<string>;
    leftOut: readonly LeftOut[];
    readonly records: Map<string, TransactionRecord>;
    /** This page has signed or tried to: its own reasons are known, which after a reload they are not. */
    ranHere: boolean;
  }
  const histories = new Map<string, History>();
  const historyOf = (owner: string): History => {
    const known = histories.get(owner) ?? { reports: new Map(), planned: new Set(), leftOut: [], records: new Map(), ranHere: false };
    histories.set(owner, known);
    return known;
  };
  const journal = deps.receipts ? createReceiptJournal(deps.receipts) : null;
  /** What was not sent, as the code the journal keeps. A signed one needs no word: the chain is asked. */
  const unsentCode = (outcome: Outcome) => (outcome === 'not-signed' || outcome === 'held' || outcome === 'refused' ? outcome : null);
  const remember = (owner: string, reports: readonly TransactionReport[], planned: readonly string[] = []) => {
    const history = historyOf(owner);
    for (const r of reports) history.reports.set(journalKey(r), r);
    for (const account of planned) history.planned.add(account);
    journal?.add(
      owner,
      reports.map((r) => ({ signature: r.signature, purpose: r.purpose, accounts: r.accounts, lastValidBlockHeight: null, unsent: unsentCode(r.outcome) })),
      planned,
    );
  };

  // ---- asking the chain -------------------------------------------------------------------------------------------------
  const blockHeight = async (): Promise<number> => parse(z.number(), await rpc({ method: 'getBlockHeight' }));
  async function statusesOf(signatures: readonly string[]): Promise<(SignatureStatus | null)[]> {
    const out: (SignatureStatus | null)[] = [];
    for (let i = 0; i < signatures.length; i += API.maxSignatureStatuses) {
      const chunk = signatures.slice(i, i + API.maxSignatureStatuses);
      const answer = parse(statusAnswer, await rpc({ method: 'getSignatureStatuses', signatures: chunk }));
      if (answer.value.length !== chunk.length) throw new ReadError('bad_answer');
      out.push(...answer.value.map((s) => (s === null ? null : { err: s.err ?? null, confirmationStatus: s.confirmationStatus ?? null, confirmations: s.confirmations ?? null })));
    }
    return out;
  }

  function close(owner: string, item: Item, outcome: Outcome, explanation: string): void {
    item.outcome = outcome;
    item.explanation = explanation;
    // A sale that was not sent on stays held until the chain says so or it expires: whoever holds the signed bytes can send them.
    const stillHeld = outcome === 'unresolved' || (outcome === 'refused' && item.pending.purpose === 'swap');
    if (!stillHeld) ledger.update(owner, item.pending.signature, null);
  }

  /** One look at all of them: the block height first, then the statuses. Returns the height and when it was read. */
  async function look(owner: string, items: readonly Item[]): Promise<{ readonly height: number; readonly at: number }> {
    const now = deps.clock.now();
    const height = await blockHeight();
    const at = deps.clock.now();
    const statuses = await statusesOf(items.map((i) => i.pending.signature));
    items.forEach((item, n) => {
      item.settlement = observe(item.settlement, { status: statuses[n] ?? null, blockHeight: height, lastValidBlockHeight: item.pending.lastValidBlockHeight, nowMs: now });
      const { settlement } = item;
      if (settlement.kind === 'confirmed') close(owner, item, 'confirmed', SAID.confirmed);
      else if (settlement.kind === 'failed') close(owner, item, 'failed', failureText(settlement.error, item.instructions));
      else if (settlement.kind === 'expired') close(owner, item, 'expired', SAID.expired);
      else if (settlement.expiredSeenAt !== item.pending.expiredSeenAt) {
        item.pending = { ...item.pending, expiredSeenAt: settlement.expiredSeenAt };
        ledger.update(owner, item.pending.signature, item.pending);
      }
    });
    return { height, at };
  }

  /** Releases whatever has been settled since it was recorded. Silent if the network cannot be asked: it stays held. */
  async function release(owner: string): Promise<void> {
    const pending = ledger.locks(owner);
    if (pending.length === 0) return;
    try {
      await look(owner, pending.map((p) => itemOf(p, null, [])));
    } catch (error) {
      if (!(error instanceof ReadError)) throw error;
    }
  }

  /** Sends one and records what the answer means. Returns how long every send should now wait (a 429 is about us, not it). */
  async function sendOne(owner: string, item: Item): Promise<number> {
    const later = (ms: number) => {
      item.nextSendAt = deps.clock.now() + ms;
    };
    try {
      const answer = parse(sendAnswer, await deps.send(item.body as Record<string, unknown>));
      if (answer.signature === item.pending.signature) item.accepted = true;
      else item.maybeSent = true;
      later(EXECUTION.resendMs);
    } catch (error) {
      if (!(error instanceof ReadError)) throw error;
      const everOut = item.accepted || item.maybeSent;
      if (error.apiCode === 'rate_limited') {
        item.throttled += 1;
        if (item.throttled >= UPSTREAM.helius.maxAttempts) item.stopSending = true;
        const wait = error.retryAfterMs ?? backoffMs({ attempt: item.throttled, baseMs: UPSTREAM.helius.baseMs, capMs: UPSTREAM.helius.capMs, jitter: UPSTREAM.jitter, random: deps.random });
        later(wait);
        return wait;
      }
      if (error.apiCode !== undefined && NOT_FORWARDED.has(error.apiCode)) {
        if (everOut) item.stopSending = true;
        else close(owner, item, 'refused', SAID.refused);
      } else if (error.apiCode === 'rpc_error' && error.rpcCode === PREFLIGHT_REFUSED) {
        // After it has once gone out, a refusal says nothing new: already processed, or too old by now.
        if (everOut) later(EXECUTION.resendMs);
        else if ((item.preflightRefusals += 1) >= 2) close(owner, item, 'refused', SAID.refused);
        else later(EXECUTION.preflightRetryMs);
      } else {
        item.maybeSent = true; // no answer is not a "no"
        later(EXECUTION.resendMs);
      }
    }
    return 0;
  }

  /** Sends (when there is something to send) and watches until every item has an outcome. */
  async function settle(owner: string, items: readonly Item[]): Promise<void> {
    const startedAt = deps.clock.now();
    let seen: { readonly height: number; readonly at: number } | null = null;
    let lookedAt = Number.NEGATIVE_INFINITY;
    let quietUntil = Number.NEGATIVE_INFINITY;
    let answeredAt = startedAt;
    const open = () => items.filter((i) => i.outcome === null);
    // Signed bytes go out only against a height read moments ago, with room left before their expiry.
    const sendable = (i: Item) =>
      i.body !== null && !i.stopSending && seen !== null && deps.clock.now() - seen.at <= EXECUTION.heightMaxAgeMs && mayResend(i.settlement, seen.height + EXECUTION.resendMarginBlocks, i.pending.lastValidBlockHeight) && deps.clock.now() >= i.nextSendAt;
    while (open().length > 0) {
      if (deps.clock.now() - lookedAt >= EXECUTION.pollMs) {
        lookedAt = deps.clock.now();
        try {
          seen = await look(owner, open());
          answeredAt = deps.clock.now();
        } catch (error) {
          if (!(error instanceof ReadError)) throw error;
          seen = null;
        }
        if (deps.clock.now() - answeredAt >= EXECUTION.giveUpMs || deps.clock.now() - startedAt >= EXECUTION.maxSettleMs) {
          for (const item of open()) close(owner, item, 'unresolved', SAID.unresolved);
        }
      }
      const due = open()
        .filter(sendable)
        .sort((a, b) => a.nextSendAt - b.nextSendAt)[0];
      if (due && deps.clock.now() >= quietUntil) {
        quietUntil = deps.clock.now() + EXECUTION.sendSpacingMs;
        const pause = await sendOne(owner, due);
        quietUntil = Math.max(quietUntil, deps.clock.now() + pause);
      }
      set({ stage: open().some((i) => i.body !== null && !i.accepted && !i.maybeSent) ? 'sending' : 'confirming' });
      if (open().length > 0) await deps.sleep(EXECUTION.sendSpacingMs);
    }
  }

  // ---- one signing request ------------------------------------------------------------------------------------------------
  /** Why a sale must not be offered, from a read made now; null if the account still holds enough of the mint. */
  async function saleProblem(owner: string, sale: NonNullable<Job['sale']>): Promise<string | null> {
    try {
      const row = (await readRows(rpc, [sale.account])).get(sale.account);
      const state = row ? accountStateFromRaw({ address: sale.account, lamports: 0n, owner: row.owner, data: fromBase64(row.data[0]), decodeAddress: base58Of32Bytes }) : null;
      const token = state?.token;
      return token && token.mint === sale.mint && token.owner === owner && token.amount >= sale.rawAmount ? null : RUN_TEXT.lessThanSale;
    } catch (error) {
      if (!(error instanceof ReadError)) throw error;
      return RUN_TEXT.noNetwork;
    }
  }

  /** One sale at a time per wallet across this browser's tabs, held from before the wallet opens until it has settled. */
  async function submitJobs(viewed: ViewedWallet, jobs: readonly Job[], planned: readonly string[]): Promise<TransactionReport[]> {
    const go = () => signAndSettle(viewed, jobs, planned);
    const selling = jobs.some((j) => j.sale);
    const reports = await (selling && deps.tabLocks ? deps.tabLocks.tryHold(`net-worthless.sale.${viewed.address}`, go, async () => jobs.map((j) => unsent(j, 'held', RUN_TEXT.saleElsewhere))) : go());
    historyOf(viewed.address).ranHere = true;
    remember(viewed.address, reports, planned);
    return reports;
  }

  async function signAndSettle(viewed: ViewedWallet, jobs: readonly Job[], planned: readonly string[]): Promise<TransactionReport[]> {
    const owner = viewed.address;
    await release(owner);
    const held: Pending['keys'][] = ledger.locks(owner).map((p) => p.keys);
    const reports = new Map<Job, TransactionReport>();
    const free: Job[] = [];
    for (const job of jobs) {
      const keys = keysOf(job.accounts, job.sale?.mint);
      // Also against the others of this batch: an account goes into one transaction.
      if (held.some((other) => other.some((k) => keys.includes(k)))) {
        reports.set(job, unsent(job, 'held', SAID.held));
        continue;
      }
      const problem = job.sale ? await saleProblem(owner, job.sale) : null;
      if (problem !== null) reports.set(job, unsent(job, 'not-signed', problem));
      else {
        held.push(keys);
        free.push(job);
      }
    }
    const answer = () => jobs.map((job) => reports.get(job) as TransactionReport);
    if (free.length === 0) return answer();

    const giveBack = (outcome: 'not-signed' | 'refused', why: string) => {
      for (const job of free) reports.set(job, unsent(job, outcome, why));
      return answer();
    };
    let recent: Recent;
    try {
      recent = parse(blockhashAnswer, await rpc({ method: 'getLatestBlockhash' })).value;
    } catch (error) {
      if (!(error instanceof ReadError)) throw error;
      return giveBack('not-signed', RUN_TEXT.noNetwork);
    }
    // The last moment before the wallet: the simulations and the blockhash took time.
    if (free.some((j) => j.expiresAt !== undefined && deps.clock.now() >= j.expiresAt)) return giveBack('not-signed', RUN_TEXT.checkLapsed);
    const prepared = free.map((job) => job.prepare(recent));
    set({ stage: 'awaiting-signature' });
    const signed = await deps.session.sign(prepared.map((p, i) => ({ bytes: p.bytes, purpose: (free[i] as Job).purpose, ...((free[i] as Job).tables ? { tables: (free[i] as Job).tables as ChainLookupTables } : {}) })), viewed);
    if (signed.kind === 'refused') return giveBack('not-signed', signed.explanation);

    const decoded = signed.transactions.map((bytes, i) => decodeTransaction(bytes, (free[i] as Job).tables));
    // The block height is needed only to bound the life of a blockhash the wallet put in.
    let heightAfterSigning = 0;
    if (decoded.some((d, i) => d.blockhash !== prepared[i]?.blockhash)) {
      try {
        heightAfterSigning = await blockHeight();
      } catch (error) {
        if (!(error instanceof ReadError)) throw error;
        return giveBack('refused', RUN_TEXT.notSentUnchecked);
      }
    }
    // Looked at again now: another tab may have signed over the same accounts while the wallet was open.
    const heldNow = ledger.locks(owner);
    const items = signed.transactions.flatMap((bytes, i) => {
      const job = free[i] as Job;
      const ours = prepared[i] as ReturnType<Job['prepare']>;
      const theirs = decoded[i] as ReturnType<typeof decodeTransaction>;
      const keys = keysOf(job.accounts, job.sale?.mint);
      if (isHeld(heldNow, keys)) {
        reports.set(job, unsent(job, 'held', SAID.held));
        return [];
      }
      const pending: Pending = {
        signature: signatureOf(bytes),
        purpose: job.purpose,
        accounts: job.accounts,
        keys,
        lastValidBlockHeight: lastValidHeightOfSigned({ signedBlockhash: theirs.blockhash, preparedBlockhash: ours.blockhash, preparedLastValidBlockHeight: ours.lastValidBlockHeight, heightAfterSigning }),
        expiredSeenAt: null,
      };
      return [{ job, item: itemOf(pending, { purpose: job.purpose, user: owner, transaction: toBase64(bytes), prepared: toBase64(ours.bytes), ...job.terms }, theirs.instructions) }];
    });

    // Written before the first send: a reload or a closed tab must still know what is out.
    const recorded = ledger.hold(owner, items.map((x) => x.item.pending), planned);
    // And what the receipt needs of them, before anything is sent: a reload must still be able to ask the chain.
    journal?.add(
      owner,
      items.map(({ item: { pending } }) => ({ signature: pending.signature, purpose: pending.purpose, accounts: pending.accounts, lastValidBlockHeight: pending.lastValidBlockHeight, unsent: null })),
      planned,
    );
    const sending = items.filter(({ job }) => recorded || job.purpose !== 'swap');
    for (const { job } of items) if (!recorded && job.purpose === 'swap') reports.set(job, unsent(job, 'refused', RUN_TEXT.notRecorded));
    set({ stage: 'sending' });
    await settle(
      owner,
      sending.map((x) => x.item),
    );
    for (const { job, item } of sending) reports.set(job, reportOf(item));
    return answer();
  }

  // ---- what the screen calls --------------------------------------------------------------------------------------------
  async function exclusive<T>(work: () => Promise<T>): Promise<T> {
    if (busy) throw new Error('a run is already in progress');
    busy = true;
    try {
      return await work();
    } finally {
      busy = false;
    }
  }

  const finished = (owner: string, stage: RunReport['stage'], transactions: readonly TransactionReport[], leftOut: readonly LeftOut[], why: string): RunReport => {
    historyOf(owner).leftOut = leftOut;
    historyOf(owner).ranHere = true;
    remember(owner, [], leftOut.map((l) => l.account));
    set({ stage, request: null, transactions });
    // A lapse may be tried again only when nothing else went wrong: after a decline, a refusal, a failure or an unknown, the
    // wallet is not asked again in this run (SPEC 9, no retry loops).
    const lapsedOnly = (t: TransactionReport) => t.outcome === 'not-signed' && t.explanation === RUN_TEXT.checkLapsed;
    const lapsed = transactions.every((t) => t.outcome === 'confirmed' || lapsedOnly(t)) && (leftOut.some((l) => l.reason === RUN_TEXT.checkLapsed) || transactions.some(lapsedOnly));
    // What may still land is not to be signed again, so that is not suggested.
    const mayStillLand = why === RUN_TEXT.waitingOnEarlier || transactions.some((t) => t.outcome === 'unresolved' || t.outcome === 'held');
    return { stage, transactions, leftOut, explanation: stage === 'done' || mayStillLand ? why : `${why} ${RUN_TEXT.signAgain}`, lapsed };
  };

  async function run(viewed: ViewedWallet, burns: readonly ConsentedBurn[], only: ReadonlySet<string> | null): Promise<RunReport> {
    const owner = viewed.address;
    const done: TransactionReport[] = [];
    const closedHere = new Set<string>();
    let leftOut: LeftOut[] = [];
    let rebuilds = 0;
    let requests = 0;
    const anyConfirmed = () => done.some((t) => t.outcome === 'confirmed');
    const stopAt = (why: string) => finished(owner, anyConfirmed() ? 'partial' : 'failed', done, leftOut, why);
    set({ stage: 'planning', request: null, transactions: [] });
    try {
      for (;;) {
        const permission = deps.session.mayAct(viewed);
        if (!permission.allowed) return stopAt(permission.explanation);
        await release(owner);
        const held = ledger.locks(owner).flatMap((p) => p.accounts);
        const gate = await prepareNextWave(owner, deps, {
          burns,
          ...(only ? { only: () => only } : {}),
          // What this run has closed stays out even if a node that is behind still lists it.
          leftOut: [...leftOut.filter((l) => l.reason !== RUN_TEXT.heldReason), ...held.map((account) => ({ account, reason: RUN_TEXT.heldReason })), ...[...closedHere].map((account) => ({ account, reason: SAID.confirmed }))],
          rebuildsAllowed: Math.max(0, BATCH.maxReplansPerRun - rebuilds),
          onStage: (stage) => set({ stage }),
        });
        rebuilds += gate.rebuilds;
        leftOut = [...new Map(gate.leftOut.filter((l) => !closedHere.has(l.account)).map((l) => [l.account, l])).values()];
        if (gate.kind === 'nothing-to-do') {
          if (held.length > 0) return stopAt(RUN_TEXT.waitingOnEarlier);
          if (leftOut.some((l) => l.reason === RUN_TEXT.checkLapsed)) return stopAt(RUN_TEXT.checkLapsed);
          return finished(owner, 'done', done, leftOut, done.length > 0 ? RUN_TEXT.done : RUN_TEXT.nothingToDo);
        }
        if (gate.kind !== 'ready') return stopAt(gate.explanation);

        const planned = [...gate.plan.closes, ...gate.plan.burns].flatMap((t) => t.plan.closes.map((c) => c.account));
        requests += 1;
        const wave = gate.wave.map((c) => c.transaction);
        const sum = (of: (t: PlannedTransaction) => bigint) => wave.reduce((n, t) => n + of(t), 0n);
        set({ request: { number: requests, of: requests - 1 + requestsFor(gate.plan, gate.bootstrap), transactions: wave.length, accounts: wave.flatMap((t) => t.accounts.map((a) => a.address as string)), rentLamports: sum((t) => t.rentLamports), feeLamports: sum((t) => t.feeLamports), netLamports: sum((t) => t.netLamports) } });
        const reports = await submitJobs(
          viewed,
          wave.map((t) => jobOf(t, burns)),
          planned,
        );
        done.push(...reports);
        set({ transactions: done });
        for (const r of reports) if (r.outcome === 'confirmed') for (const a of r.accounts) closedHere.add(a);
        // The next wave only after every one of this one confirmed: no retry, no second prompt the user did not ask for.
        const trouble = reports.find((r) => r.outcome === 'unresolved') ?? reports.find((r) => r.outcome !== 'confirmed');
        if (trouble) {
          const own = trouble.outcome === 'not-signed' || trouble.outcome === 'unresolved' || trouble.outcome === 'held';
          const sentBefore = done.some((t) => t.signature !== null);
          return stopAt(own ? (sentBefore ? afterSomeWasSent(trouble.explanation) : trouble.explanation) : RUN_TEXT.partial);
        }
      }
    } catch (error) {
      if (!(error instanceof ReadError)) throw error;
      return stopAt(RUN_TEXT.noNetwork);
    } finally {
      ledger.tidy(owner);
    }
  }

  return {
    getState: () => state,
    subscribe(listener: (s: ExecutorState) => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** The whole cleanup, wave by wave, from fresh reads. */
    run: (viewed: ViewedWallet, options: { readonly burns?: readonly ConsentedBurn[]; readonly only?: ReadonlySet<string> } = {}) => exclusive(() => run(viewed, (options.burns ?? []).filter(madeByConsent), options.only ?? null)),
    /** The accounts an earlier transaction may still act on, after asking the chain again. */
    heldAccounts: async (owner: string): Promise<readonly string[]> => {
      await release(owner);
      return ledger.locks(owner).flatMap((p) => p.accounts);
    },
    /** One signing request for transactions built elsewhere (a sale, R4.3). */
    submit: (viewed: ViewedWallet, jobs: readonly Job[]) =>
      exclusive(async () => {
        set({ request: null, transactions: [] });
        const reports = await submitJobs(viewed, jobs, []);
        const confirmed = reports.filter((r) => r.outcome === 'confirmed').length;
        set({ stage: confirmed === reports.length ? 'done' : confirmed > 0 ? 'partial' : 'failed', transactions: reports });
        ledger.tidy(viewed.address);
        return reports;
      }),
    /** False while a sale of this token may still land. */
    maySell: (owner: string, mint: string): boolean => !isHeld(ledger.locks(owner), [mintKey(mint)]),
    /** After a reload: settles every transaction of the interrupted run, without sending anything, and counts what is left. Null when there is nothing to resume. */
    resume: (owner: string) =>
      exclusive(async (): Promise<ResumeReport | null> => {
        const before = ledger.read(owner);
        const signed = [...new Map([...before.sent, ...ledger.locks(owner)].map((p) => [p.signature, p])).values()];
        if (before.planned.length === 0 && signed.length === 0) return null;
        set({ stage: 'confirming', transactions: [] });
        const items = signed.map((p) => itemOf(p, null, []));
        try {
          await settle(owner, items);
          const transactions = items.map(reportOf);
          remember(owner, transactions, before.planned);
          const reading = await readWallet(owner, { rpc, clock: deps.clock, pause: deps.pause });
          const counts = resumeCounts(before.planned, new Set(reading.accounts.map((a) => a.address as string)));
          set({ transactions });
          ledger.tidy(owner);
          // What was closing and what was selling are told apart: each has its own sentence.
          const sales = transactions.filter((t) => t.purpose === 'swap');
          const unknown = sales.filter((t) => t.outcome === 'unresolved').length;
          const sold = sales.filter((t) => t.outcome === 'confirmed').length;
          const said = [
            ...(before.planned.length > 0 ? [RUN_TEXT.alreadyClosed(counts.closed, counts.remaining)] : []),
            ...(sales.length > 0 ? [RUN_TEXT.salesResumed(sold, sales.length - sold - unknown, unknown)] : []),
            ...(counts.remaining > 0 && !transactions.some((t) => t.outcome === 'unresolved') ? [RUN_TEXT.signAgain] : []),
          ].join(' ');
          return { ...counts, transactions, explanation: said };
        } finally {
          set({ stage: 'idle' });
        }
      }),
    /**
     * What the chain says of everything this session did for the owner (SPEC 4.7). After a reload the list comes from the journal and
     * everything else is read again: a signed transaction is unknown until the chain says otherwise.
     */
    receipt: (owner: string): Promise<Receipt> => {
      const history = historyOf(owner);
      const kept = journal?.read(owner) ?? { planned: [], entries: [] };
      const reports = new Map<string, TransactionReport>(
        kept.entries.map((e) => {
          const outcome: Outcome = e.unsent ?? 'unresolved';
          const explanation = e.unsent === 'not-signed' ? RECEIPT_TEXT.notSigned : OUTCOME_TEXT[e.unsent ?? 'unresolved'];
          return [journalKey(e), { outcome, purpose: e.purpose, accounts: e.accounts, signature: e.signature, explanation }];
        }),
      );
      // What this page saw itself replaces what the journal could only name, in the order first seen.
      for (const [key, report] of history.reports) reports.set(key, report);
      return readReceipt(
        {
          ...{ owner, transactions: [...reports.values()], planned: [...new Set([...kept.planned, ...history.planned])], leftOut: history.leftOut },
          lastValid: new Map(kept.entries.flatMap((e) => (e.signature !== null && e.lastValidBlockHeight !== null ? [[e.signature, e.lastValidBlockHeight] as const] : []))),
          ...(history.ranHere ? {} : { unexplained: RECEIPT_TEXT.stillThere }),
        },
        { rpc, sleep: deps.sleep, ...(deps.symbols ? { symbols: deps.symbols } : {}) },
        history.records,
      );
    },
    clearLocalData: (): void => {
      ledger.clear();
      journal?.clear();
      histories.clear();
    },
  };
}

export type Executor = ReturnType<typeof createExecutor>;
