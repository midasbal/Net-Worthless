// R1.8, R5.1: the receipt (planning/R18_DESIGN.md, R51_DESIGN.md). Pure. Every figure comes from the chain's own record of a
// transaction (`getTransaction`): one without a readable record adds nothing to the totals. Gross returned is the lamports of the
// accounts that were closed; net change is the fee payer's balance change, fees included (SPEC 4.4, A12). A sale's proceeds are the
// route's output, not the wallet's change, and what was quoted is read from the route in the landed transaction. Each transaction
// has a standing, and the whole has one: only "complete" says everything went through.
import * as z from 'zod/mini';

import { EXPLORER_TX_URL, LIGHTHOUSE, PROGRAM_IDS, WRAPPED_SOL_MINT } from './constants';
import { fromBaseUnits, tryParseU64 } from './money';
import { refusalSentence } from './simulation-failure';
import { minimumReceivedFor, recordedRouteOf, type Purpose, type RouteArguments } from './solana';
import { RECEIPT_TEXT, RUN_TEXT } from './copy/run';
import type { UntrustedText } from './untrusted-text';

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

interface TokenHolding {
  readonly mint: string;
  readonly amount: bigint;
  readonly decimals: number;
}

export interface TransactionRecord {
  readonly error: unknown;
  readonly feeLamports: bigint;
  /** By address. Lamports are absent for an account whose balance could not be read exactly. */
  readonly lamports: ReadonlyMap<string, { readonly before: bigint; readonly after: bigint }>;
  readonly tokensBefore: ReadonlyMap<string, TokenHolding>;
  readonly tokensAfter: ReadonlyMap<string, TokenHolding>;
  /** The first account of the message: who paid the fee. */
  readonly feePayer: string;
  /** The program of each top-level instruction, in order (the index an instruction error names). */
  readonly programs: readonly string[];
  /** The Jupiter route in it, if it has exactly one this app can read. */
  readonly route: (RouteArguments & { readonly destinationMint: string }) | null;
}

const balances = z.array(z.nullable(z.string()));
const tokenBalances = z.optional(z.nullable(z.array(z.object({ accountIndex: z.number(), mint: z.string(), uiTokenAmount: z.object({ amount: z.string(), decimals: z.number() }) }))));
const answer = z.object({
  meta: z.object({ err: z.unknown(), fee: z.number().check(z.int(), z.nonnegative()), preBalances: balances, postBalances: balances, preTokenBalances: tokenBalances, postTokenBalances: tokenBalances }),
  transaction: z.object({
    signatures: z.array(z.string()),
    message: z.object({
      accountKeys: z.array(z.object({ pubkey: z.string() })),
      instructions: z.optional(z.array(z.object({ programId: z.string(), data: z.optional(z.string()), accounts: z.optional(z.array(z.string())) }))),
    }),
  }),
});

/** The `getTransaction` answer our route gives (jsonParsed), for the signature asked. Null if there is none or it is not that. */
export function transactionRecordOf(raw: unknown, signature: string): TransactionRecord | null {
  const parsed = z.safeParse(answer, raw);
  if (!parsed.success || parsed.data.transaction.signatures[0] !== signature) return null;
  const { meta, transaction } = parsed.data;
  const keys = transaction.message.accountKeys.map((k) => k.pubkey);
  if (meta.preBalances.length !== keys.length || meta.postBalances.length !== keys.length) return null;
  const lamports = new Map<string, { before: bigint; after: bigint }>();
  keys.forEach((key, i) => {
    const before = tryParseU64(meta.preBalances[i] ?? '');
    const after = tryParseU64(meta.postBalances[i] ?? '');
    if (before !== undefined && after !== undefined) lamports.set(key, { before, after });
  });
  const holdings = (list: z.infer<typeof tokenBalances>) =>
    new Map(
      (list ?? []).flatMap((t): [string, TokenHolding][] => {
        const key = keys[t.accountIndex];
        const amount = tryParseU64(t.uiTokenAmount.amount);
        return key === undefined || amount === undefined ? [] : [[key, { mint: t.mint, amount, decimals: t.uiTokenAmount.decimals }]];
      }),
    );
  const instructions = transaction.message.instructions ?? [];
  return {
    ...{ error: meta.err ?? null, feeLamports: BigInt(meta.fee), lamports, tokensBefore: holdings(meta.preTokenBalances), tokensAfter: holdings(meta.postTokenBalances) },
    ...{ feePayer: keys[0] ?? '', programs: instructions.map((i) => i.programId), route: recordedRouteOf(instructions) },
  };
}

export interface TokenAmount {
  readonly account: string;
  readonly mint: string;
  readonly rawAmount: bigint;
  readonly decimals: number;
  /** CoinGecko's symbol, sanitised, asked for when the receipt is read; null without one (the screen shows the mint). */
  readonly symbol: UntrustedText | null;
}

/** What became of one transaction, for a screen. `unknown` is never counted as landed or failed. */
export type Standing = 'landed' | 'failed' | 'did-not-land' | 'unknown' | 'never-sent';

export interface ReceiptTransaction extends TransactionReport {
  readonly standing: Standing;
  /** For a sale to SOL that went through: what its route quoted and would have refused to go under, from the transaction itself. */
  readonly quoted: { readonly lamports: bigint; readonly minimumLamports: bigint } | null;
  readonly explorerUrl: string | null;
  /** The figures below were read from the chain's record of this transaction. */
  readonly verified: boolean;
  readonly feeLamports: bigint | null;
  readonly walletChangeLamports: bigint | null;
  readonly closed: readonly { readonly account: string; readonly lamports: bigint }[];
  readonly burned: readonly TokenAmount[];
  readonly sold: readonly TokenAmount[];
  /**
   * What a sale's route paid, in lamports: the wallet's change with the fee put back and with what an existing wrapped-SOL account
   * already held taken off (the sale unwraps that too). Null for anything but a sale that went through.
   */
  readonly received: { readonly lamports: bigint; readonly unwrappedLamports: bigint; /** Said when the wallet's SOL grew by more than the route paid. */ readonly note: string | null } | null;
}

export interface Receipt {
  readonly owner: string;
  /** Everything here reflects the network at this commitment (X2). */
  readonly commitment: 'confirmed';
  readonly transactions: readonly ReceiptTransaction[];
  readonly closedAccounts: number;
  readonly grossReturnedLamports: bigint;
  readonly netChangeLamports: bigint;
  readonly feeLamports: bigint;
  /** Only `complete` reads as success. `unknown` outranks the rest: nothing is concluded while something is unchecked. */
  readonly status: 'complete' | 'partial' | 'nothing' | 'unknown';
  readonly headline: string;
  /** SPEC A12, one sentence for each of the two figures. */
  readonly definitions: { readonly gross: string; readonly net: string };
  /** False when a transaction that ran, or may have, could not be read: the totals then cover only the verified ones. */
  readonly figuresComplete: boolean;
  /** Planned accounts that are still there, and why; null when that could not be read. */
  readonly undone: readonly { readonly account: string; readonly reason: string }[] | null;
  readonly balanceLamports: bigint | null;
}

const STANDING: Record<Outcome, Standing> = { confirmed: 'landed', failed: 'failed', expired: 'did-not-land', unresolved: 'unknown', refused: 'never-sent', 'not-signed': 'never-sent', held: 'never-sent' };

/** The token program's codes this app has a sentence for. */
const KNOWN_CODES: ReadonlySet<number> = new Set([1, 11, 17, 35]);

/** Why a landed transaction failed, from its own record and the app's existing sentences. */
function failureSentence(record: TransactionRecord): string {
  const detail = (record.error as { InstructionError?: unknown } | null)?.InstructionError;
  const [index, why] = Array.isArray(detail) ? (detail as unknown[]) : [];
  const program = typeof index === 'number' ? record.programs[index] : undefined;
  const code = (why as { Custom?: unknown } | undefined)?.Custom;
  if (program === LIGHTHOUSE.programId) return RUN_TEXT.ranAndFailed(RUN_TEXT.walletGuardStopped);
  const known = (program === PROGRAM_IDS.token || program === PROGRAM_IDS.token2022) && typeof code === 'number' && KNOWN_CODES.has(code);
  return RUN_TEXT.ranAndFailed(known ? `${refusalSentence(code)} ` : '');
}

function entry(owner: string, report: TransactionReport, record: TransactionRecord | null): ReceiptTransaction {
  const explorerUrl = report.signature === null ? null : `${EXPLORER_TX_URL}${report.signature}`;
  const unread: ReceiptTransaction = { ...report, standing: STANDING[report.outcome], quoted: null, explorerUrl, verified: false, feeLamports: null, walletChangeLamports: null, closed: [], burned: [], sold: [], received: null };
  const wallet = record?.lamports.get(owner);
  // A record counts only if this wallet paid for it and every account the transaction was for is in it.
  if (record === null || !wallet || record.feePayer !== owner || !report.accounts.every((a) => record.lamports.has(a))) return unread;
  // The chain's record outranks what the run believed: an "expired" one that is there did land.
  const outcome = record.error === null ? ('confirmed' as const) : ('failed' as const);
  const ran = outcome === 'confirmed' ? report.accounts : [];
  const closed = ran.flatMap((account) => {
    const l = record.lamports.get(account);
    return l && l.before > 0n && l.after === 0n ? [{ account, lamports: l.before }] : [];
  });
  const left = ran.flatMap((account): TokenAmount[] => {
    const before = record.tokensBefore.get(account);
    const moved = before ? before.amount - (record.tokensAfter.get(account)?.amount ?? 0n) : 0n;
    return before && moved > 0n ? [{ account, mint: before.mint, rawAmount: moved, decimals: before.decimals, symbol: null }] : [];
  });
  // Proceeds are said only for a route that pays in SOL: this app builds no other sale, and a guess would read as a figure.
  const route = report.purpose === 'swap' && outcome === 'confirmed' && record.route?.destinationMint === WRAPPED_SOL_MINT ? record.route : null;
  const succeeded = report.outcome === 'confirmed' ? report.explanation : RECEIPT_TEXT.overruledConfirmed;
  return {
    ...unread,
    outcome,
    standing: STANDING[outcome],
    quoted: route ? { lamports: route.quotedOutAmount, minimumLamports: minimumReceivedFor(route.quotedOutAmount, BigInt(route.slippageBps)) } : null,
    explanation: outcome === 'failed' ? failureSentence(record) : succeeded,
    verified: true,
    feeLamports: record.feeLamports,
    walletChangeLamports: wallet.after - wallet.before,
    closed,
    burned: report.purpose === 'swap' ? [] : left,
    sold: report.purpose === 'swap' ? left : [],
    received: route ? proceeds(record, wallet.after - wallet.before) : null,
  };
}

function proceeds(record: TransactionRecord, walletChange: bigint): NonNullable<ReceiptTransaction['received']> {
  let unwrapped = 0n;
  for (const [account, holding] of record.tokensBefore) {
    const lamports = record.lamports.get(account);
    // A wrapped-SOL account that was there before and is gone after: its lamports came back, and are not what the sale paid.
    if (holding.mint === WRAPPED_SOL_MINT && lamports && lamports.after === 0n) unwrapped += lamports.before;
  }
  const note = unwrapped > 0n ? RECEIPT_TEXT.unwrapped(fromBaseUnits(unwrapped, 9).toFixed()) : null;
  return { lamports: walletChange + record.feeLamports - unwrapped, unwrappedLamports: unwrapped, note };
}

export interface ReceiptInput {
  readonly owner: string;
  readonly transactions: readonly TransactionReport[];
  /** Records by signature, for those that could be read. */
  readonly records: ReadonlyMap<string, TransactionRecord>;
  readonly planned: readonly string[];
  readonly leftOut: readonly { readonly account: string; readonly reason: string }[];
  /** The planned accounts that still exist; null when that could not be read. */
  readonly present: ReadonlySet<string> | null;
  readonly balanceLamports: bigint | null;
  /** By mint. */
  readonly symbols?: ReadonlyMap<string, UntrustedText>;
  /** What is said of an account still there that nothing here explains (after a reload the run's own reasons are gone). */
  readonly unexplained?: string;
}

/**
 * Unknown first; then nothing; then "partial" if anything did not go through that nothing later made good (a request declined and
 * then signed again is not a shortfall); else complete.
 */
function standingOfAll(transactions: readonly ReceiptTransaction[], undone: Receipt['undone']): Receipt['status'] {
  const unchecked = (t: ReceiptTransaction) => t.standing === 'unknown' || ((t.standing === 'landed' || t.standing === 'failed') && !t.verified);
  if (undone === null || transactions.some(unchecked)) return 'unknown';
  if (!transactions.some((t) => t.standing === 'landed')) return 'nothing';
  const madeGood = (t: ReceiptTransaction, at: number) => {
    const later = new Set(transactions.slice(at + 1).flatMap((l) => (l.standing === 'landed' ? l.accounts : [])));
    return t.accounts.every((a) => later.has(a));
  };
  return undone.length > 0 || transactions.some((t, i) => t.standing !== 'landed' && !madeGood(t, i)) ? 'partial' : 'complete';
}

export function buildReceipt(input: ReceiptInput): Receipt {
  const named = (list: readonly TokenAmount[]) => list.map((t) => ({ ...t, symbol: input.symbols?.get(t.mint) ?? null }));
  const transactions = input.transactions
    .map((t) => entry(input.owner, t, t.signature === null ? null : (input.records.get(t.signature) ?? null)))
    .map((t) => ({ ...t, burned: named(t.burned), sold: named(t.sold) }));
  const closed = new Map(transactions.flatMap((t) => t.closed.map((c) => [c.account, c.lamports] as const)));
  const sum = (values: readonly (bigint | null)[]) => values.reduce<bigint>((a, b) => a + (b ?? 0n), 0n);
  const reasons = new Map<string, string>(input.leftOut.map((l) => [l.account, l.reason]));
  for (const t of transactions) if (t.standing !== 'landed') for (const account of t.accounts) reasons.set(account, t.explanation);
  const { present } = input;
  // Closed by one of these and there again (someone sent to it since) is not work left undone.
  const undone =
    present === null ? null : [...new Set([...input.planned, ...input.leftOut.map((l) => l.account)])].filter((a) => present.has(a) && !closed.has(a)).map((account) => ({ account, reason: reasons.get(account) ?? input.unexplained ?? RECEIPT_TEXT.notReached }));
  const status = standingOfAll(transactions, undone);
  return {
    owner: input.owner,
    commitment: 'confirmed',
    transactions,
    closedAccounts: closed.size,
    grossReturnedLamports: sum([...closed.values()]),
    netChangeLamports: sum(transactions.map((t) => t.walletChangeLamports)),
    feeLamports: sum(transactions.map((t) => t.feeLamports)),
    status,
    headline: RECEIPT_TEXT.headline[status],
    definitions: { gross: RECEIPT_TEXT.gross, net: RECEIPT_TEXT.net },
    figuresComplete: transactions.every((t) => t.verified || !(t.outcome === 'confirmed' || t.outcome === 'failed' || t.outcome === 'unresolved')),
    undone,
    balanceLamports: input.balanceLamports,
  };
}
