// R1.7: the execution state machine (planning/R17_DESIGN.md). Headless: the screen subscribes and shows. One signing request per
// wave: gate, blockhash, signature, send, and every transaction settled before anything else is done. It keeps, never breaks,
// three rules: an account is in at most one unresolved transaction; signed bytes go out only while their blockhash is good; nothing
// is signed over an account (or, for a sale, a mint) whose earlier signature is unresolved. Sentences are provisional copy.
import * as z from 'zod/mini';

import { type PlannedTransaction } from '@core/batch-planner';
import { lastValidHeightOfSigned, mayResend, observe, type Settlement, type SignatureStatus } from '@core/confirmation';
import { API, BATCH, EXECUTION, LIGHTHOUSE, UPSTREAM } from '@core/constants';
import { backoffMs } from '@core/flow';
import type { GateApproved } from '@core/gate';
import { isHeld, keysOf, mintKey, readRecord, RECORD_KEY, remembering, resumeCounts, writeRecord, type Pending, type RecordStore } from '@core/run-record';
import { blameOf, failedInstruction, refusalSentence } from '@core/simulation-failure';
import { assembleV0, decodeTransaction, signatureOf, toBase64, type ChainLookupTables, type DecodedInstruction, type Purpose } from '@core/solana';

import { ReadError, readWallet, type RpcCall } from './account-reader';
import { prepareNextWave, withRetries, type GateDeps, type LeftOut } from './simulation-gate';
import type { ViewedWallet, WalletSession } from './wallet/session';

export type RunStage = 'idle' | 'planning' | 'simulating' | 'awaiting-signature' | 'sending' | 'confirming' | 'done' | 'partial' | 'failed';

export type Outcome =
  | 'confirmed'
  /** It ran and failed; its fee was taken. */
  | 'failed'
  /** It did not land and cannot any more. */
  | 'expired'
  /** It was not sent on. */
  | 'refused'
  /** Sent, but the network could not be asked what became of it. */
  | 'unresolved'
  | 'not-signed'
  /** Not offered: an earlier transaction over the same accounts or token is unresolved. */
  | 'held';

export interface TransactionReport {
  readonly outcome: Outcome;
  readonly purpose: Purpose;
  readonly accounts: readonly string[];
  readonly signature: string | null;
  readonly explanation: string;
}

export interface Recent {
  readonly blockhash: string;
  readonly lastValidBlockHeight: number;
}

/** One transaction to be signed and sent. */
export interface Job {
  readonly purpose: Purpose;
  readonly accounts: readonly string[];
  /** For a sale: the mint sold. */
  readonly saleMint?: string;
  /** The unsigned transaction on this blockhash (a sale built elsewhere returns its own bytes and its own blockhash). */
  readonly prepare: (recent: Recent) => Recent & { readonly bytes: Uint8Array };
  /** The `plan` or `sale` that `/api/send` judges it by. */
  readonly terms: Readonly<Record<string, unknown>>;
  readonly tables?: ChainLookupTables;
}

export function jobOf(t: PlannedTransaction): Job {
  return {
    purpose: t.purpose,
    accounts: t.plan.closes.map((c) => c.account),
    prepare: (recent) => ({ ...recent, bytes: assembleV0({ feePayer: t.user, blockhash: recent.blockhash, lastValidBlockHeight: BigInt(recent.lastValidBlockHeight), instructions: t.instructions }).bytes }),
    terms: { plan: { closes: t.plan.closes, burns: t.plan.burns.map((b) => ({ account: b.account, mint: b.mint, rawAmount: b.rawAmount.toString(), decimals: b.decimals, program: b.program })), harvests: t.plan.harvests ?? [] } },
  };
}

export interface ExecutorState {
  readonly stage: RunStage;
  /** Of the run in progress, or of the last one. */
  readonly transactions: readonly TransactionReport[];
}

export interface RunReport {
  readonly stage: 'done' | 'partial' | 'failed';
  readonly transactions: readonly TransactionReport[];
  readonly leftOut: readonly LeftOut[];
  readonly explanation: string;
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
}

const SAID: Record<Exclude<Outcome, 'failed' | 'not-signed'>, string> = {
  confirmed: 'Confirmed.',
  expired: 'It did not land before its time ran out, so nothing in it happened and no fee was charged.',
  refused: 'It was refused before it reached the network, so nothing happened.',
  unresolved: 'It could not be checked. It may still have landed: look again before doing anything else with these accounts.',
  held: 'An earlier transaction for this may still land, so it is not offered again yet.',
};
const HELD_REASON = 'An earlier transaction for it may still land.';
const NOT_RECORDED = 'This browser could not keep a record of the sale, so it was not sent.';
const NO_NETWORK = 'The network could not be reached. Nothing more was asked of your wallet.';
const NOT_SENT_UNCHECKED = 'It was signed but not sent: the network could not be reached to check how long it stays valid.';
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
  const why = failedInstruction(error, instructions)?.programId === LIGHTHOUSE.programId ? 'A safety check your wallet added stopped it. ' : blame.kind === 'accounts' ? `${refusalSentence(blame.code)} ` : '';
  return `The network ran it and it failed. ${why}Nothing in it happened, and its fee was charged.`;
}

export function createExecutor(deps: ExecutorDeps) {
  const rpc = withRetries(deps.rpc, deps);
  const storage = remembering(deps.storage);
  const listeners = new Set<(state: ExecutorState) => void>();
  let state: ExecutorState = { stage: 'idle', transactions: [] };
  let busy = false;
  const set = (next: Partial<ExecutorState>) => {
    state = { ...state, ...next };
    for (const listener of listeners) listener(state);
  };

  // ---- the record -----------------------------------------------------------------------------------------------------
  const record = (owner: string) => readRecord(storage, owner);
  const hold = (owner: string, pending: readonly Pending[], planned: readonly string[] = []): boolean => {
    const now = record(owner);
    return writeRecord(storage, owner, { planned: [...new Set([...now.planned, ...planned])], pending: [...now.pending, ...pending] }, true);
  };
  const update = (owner: string, signature: string, next: Pending | null) => {
    const now = record(owner);
    writeRecord(storage, owner, { planned: now.planned, pending: now.pending.flatMap((p) => (p.signature !== signature ? [p] : next ? [next] : [])) }, true);
  };
  const tidy = (owner: string) => {
    const now = record(owner);
    if (now.pending.length === 0) writeRecord(storage, owner, { planned: [], pending: [] }, false);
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
    if (!stillHeld) update(owner, item.pending.signature, null);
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
        update(owner, item.pending.signature, item.pending);
      }
    });
    return { height, at };
  }

  /** Releases whatever has been settled since it was recorded. Silent if the network cannot be asked: it stays held. */
  async function release(owner: string): Promise<void> {
    const pending = record(owner).pending;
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
  async function submitJobs(viewed: ViewedWallet, jobs: readonly Job[], planned: readonly string[]): Promise<TransactionReport[]> {
    const owner = viewed.address;
    await release(owner);
    const held: Pending['keys'][] = record(owner).pending.map((p) => p.keys);
    const reports = new Map<Job, TransactionReport>();
    const free: Job[] = [];
    for (const job of jobs) {
      const keys = keysOf(job.accounts, job.saleMint);
      // Also against the others of this batch: an account goes into one transaction.
      if (held.some((other) => other.some((k) => keys.includes(k)))) reports.set(job, unsent(job, 'held', SAID.held));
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
      return giveBack('not-signed', NO_NETWORK);
    }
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
        return giveBack('refused', NOT_SENT_UNCHECKED);
      }
    }
    // Looked at again now: another tab may have signed over the same accounts while the wallet was open.
    const heldNow = record(owner).pending;
    const items = signed.transactions.flatMap((bytes, i) => {
      const job = free[i] as Job;
      const ours = prepared[i] as ReturnType<Job['prepare']>;
      const theirs = decoded[i] as ReturnType<typeof decodeTransaction>;
      const keys = keysOf(job.accounts, job.saleMint);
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
    const recorded = hold(owner, items.map((x) => x.item.pending), planned);
    const sending = items.filter(({ job }) => recorded || job.purpose !== 'swap');
    for (const { job } of items) if (!recorded && job.purpose === 'swap') reports.set(job, unsent(job, 'refused', NOT_RECORDED));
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

  const finished = (stage: RunReport['stage'], transactions: readonly TransactionReport[], leftOut: readonly LeftOut[], explanation: string): RunReport => {
    set({ stage, transactions });
    return { stage, transactions, leftOut, explanation };
  };

  async function run(viewed: ViewedWallet, burns: readonly GateApproved[]): Promise<RunReport> {
    const owner = viewed.address;
    const done: TransactionReport[] = [];
    const closedHere = new Set<string>();
    let leftOut: LeftOut[] = [];
    let rebuilds = 0;
    const anyConfirmed = () => done.some((t) => t.outcome === 'confirmed');
    const stopAt = (why: string) => finished(anyConfirmed() ? 'partial' : 'failed', done, leftOut, why);
    set({ stage: 'planning', transactions: [] });
    try {
      for (;;) {
        const permission = deps.session.mayAct(viewed);
        if (!permission.allowed) return stopAt(permission.explanation);
        await release(owner);
        const held = record(owner).pending.flatMap((p) => p.accounts);
        const gate = await prepareNextWave(owner, deps, {
          burns,
          // What this run has closed stays out even if a node that is behind still lists it.
          leftOut: [...leftOut.filter((l) => l.reason !== HELD_REASON), ...held.map((account) => ({ account, reason: HELD_REASON })), ...[...closedHere].map((account) => ({ account, reason: SAID.confirmed }))],
          rebuildsAllowed: Math.max(0, BATCH.maxReplansPerRun - rebuilds),
          onStage: (stage) => set({ stage }),
        });
        rebuilds += gate.rebuilds;
        leftOut = [...new Map(gate.leftOut.filter((l) => !closedHere.has(l.account)).map((l) => [l.account, l])).values()];
        if (gate.kind === 'nothing-to-do') {
          return held.length > 0
            ? finished(anyConfirmed() ? 'partial' : 'failed', done, leftOut, 'Some accounts are waiting for an earlier transaction that may still land. Look again in a few minutes.')
            : finished('done', done, leftOut, done.length > 0 ? 'Done.' : 'There is nothing to take back here.');
        }
        if (gate.kind !== 'ready') return stopAt(gate.explanation);

        const planned = [...gate.plan.closes, ...gate.plan.burns].flatMap((t) => t.plan.closes.map((c) => c.account));
        const reports = await submitJobs(
          viewed,
          gate.wave.map((c) => jobOf(c.transaction)),
          planned,
        );
        done.push(...reports);
        set({ transactions: done });
        for (const r of reports) if (r.outcome === 'confirmed') for (const a of r.accounts) closedHere.add(a);
        // The next wave only after every one of this one confirmed: no retry, no second prompt the user did not ask for.
        const trouble = reports.find((r) => r.outcome === 'unresolved') ?? reports.find((r) => r.outcome !== 'confirmed');
        if (trouble) {
          const own = trouble.outcome === 'not-signed' || trouble.outcome === 'unresolved' || trouble.outcome === 'held';
          return stopAt(own ? trouble.explanation : 'Part of it did not go through. Start again to continue with what is left: your wallet will ask you to sign again.');
        }
      }
    } catch (error) {
      if (!(error instanceof ReadError)) throw error;
      return stopAt(NO_NETWORK);
    } finally {
      tidy(owner);
    }
  }

  return {
    getState: () => state,
    subscribe(listener: (s: ExecutorState) => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** The whole cleanup, wave by wave, from fresh reads. */
    run: (viewed: ViewedWallet, options: { readonly burns?: readonly GateApproved[] } = {}) => exclusive(() => run(viewed, options.burns ?? [])),
    /** One signing request for transactions built elsewhere (a sale, R4.3). */
    submit: (viewed: ViewedWallet, jobs: readonly Job[]) =>
      exclusive(async () => {
        set({ transactions: [] });
        const reports = await submitJobs(viewed, jobs, []);
        const confirmed = reports.filter((r) => r.outcome === 'confirmed').length;
        set({ stage: confirmed === reports.length ? 'done' : confirmed > 0 ? 'partial' : 'failed', transactions: reports });
        tidy(viewed.address);
        return reports;
      }),
    /** False while a sale of this token may still land. */
    maySell: (owner: string, mint: string): boolean => !isHeld(record(owner).pending, [mintKey(mint)]),
    /** After a reload: settles what was out, without sending anything, and counts what is left. Null when there is nothing to resume. */
    resume: (owner: string) =>
      exclusive(async (): Promise<ResumeReport | null> => {
        const before = record(owner);
        if (before.planned.length === 0 && before.pending.length === 0) return null;
        set({ stage: 'confirming', transactions: [] });
        const items = before.pending.map((p) => itemOf(p, null, []));
        try {
          await settle(owner, items);
          const reading = await readWallet(owner, { rpc, clock: deps.clock, pause: deps.pause });
          const counts = resumeCounts(before.planned, new Set(reading.accounts.map((a) => a.address as string)));
          const transactions = items.map(reportOf);
          set({ transactions });
          tidy(owner);
          return { ...counts, transactions, explanation: `You've already closed ${counts.closed} accounts; ${counts.remaining} remain.` };
        } finally {
          set({ stage: 'idle' });
        }
      }),
    clearLocalData: (): void => {
      try {
        storage.removeItem(RECORD_KEY);
      } catch {
        // A storage that cannot be written holds nothing of ours; the copy in memory is cleared.
      }
    },
  };
}

export type Executor = ReturnType<typeof createExecutor>;
