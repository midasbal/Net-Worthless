// R1.8: the receipt data (planning/R18_DESIGN.md). Pure. Every figure comes from the chain's own record of a transaction
// (`getTransaction`): a transaction without a readable record adds nothing to the totals and makes the receipt incomplete.
// Gross returned is the lamports of the accounts that were closed; net change is the fee payer's balance change, fees included
// (SPEC 4.4, A12). A sale's proceeds are the route's output, not the wallet's change (R4.3). Sentences are provisional copy.
import * as z from 'zod/mini';

import { EXPLORER_TX_URL, WRAPPED_SOL_MINT } from './constants';
import { fromBaseUnits, tryParseU64 } from './money';
import type { Purpose } from './solana';
import { RECEIPT_TEXT } from './copy/run';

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
}

const balances = z.array(z.nullable(z.string()));
const tokenBalances = z.optional(z.nullable(z.array(z.object({ accountIndex: z.number(), mint: z.string(), uiTokenAmount: z.object({ amount: z.string(), decimals: z.number() }) }))));
const answer = z.object({
  meta: z.object({ err: z.unknown(), fee: z.number().check(z.int(), z.nonnegative()), preBalances: balances, postBalances: balances, preTokenBalances: tokenBalances, postTokenBalances: tokenBalances }),
  transaction: z.object({ signatures: z.array(z.string()), message: z.object({ accountKeys: z.array(z.object({ pubkey: z.string() })) }) }),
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
  return { error: meta.err ?? null, feeLamports: BigInt(meta.fee), lamports, tokensBefore: holdings(meta.preTokenBalances), tokensAfter: holdings(meta.postTokenBalances) };
}

export interface TokenAmount {
  readonly account: string;
  readonly mint: string;
  readonly rawAmount: bigint;
  readonly decimals: number;
}

export interface ReceiptTransaction extends TransactionReport {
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
  /** False when a transaction that ran, or may have, could not be read: the totals then cover only the verified ones. */
  readonly complete: boolean;
  /** Planned accounts that are still there, and why; null when that could not be read. */
  readonly undone: readonly { readonly account: string; readonly reason: string }[] | null;
  readonly balanceLamports: bigint | null;
}

const OVERRULED = { confirmed: RECEIPT_TEXT.overruledConfirmed, failed: RECEIPT_TEXT.overruledFailed } as const;

function entry(owner: string, report: TransactionReport, record: TransactionRecord | null): ReceiptTransaction {
  const explorerUrl = report.signature === null ? null : `${EXPLORER_TX_URL}${report.signature}`;
  const unread: ReceiptTransaction = { ...report, explorerUrl, verified: false, feeLamports: null, walletChangeLamports: null, closed: [], burned: [], sold: [], received: null };
  const wallet = record?.lamports.get(owner);
  if (record === null || !wallet || !report.accounts.every((a) => record.lamports.has(a))) return unread;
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
    return before && moved > 0n ? [{ account, mint: before.mint, rawAmount: moved, decimals: before.decimals }] : [];
  });
  return {
    ...unread,
    outcome,
    explanation: outcome === report.outcome ? report.explanation : OVERRULED[outcome],
    verified: true,
    feeLamports: record.feeLamports,
    walletChangeLamports: wallet.after - wallet.before,
    closed,
    burned: report.purpose === 'swap' ? [] : left,
    sold: report.purpose === 'swap' ? left : [],
    received: report.purpose === 'swap' && outcome === 'confirmed' ? proceeds(record, wallet.after - wallet.before) : null,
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
}

const NOT_REACHED = RECEIPT_TEXT.notReached;

export function buildReceipt(input: ReceiptInput): Receipt {
  const transactions = input.transactions.map((t) => entry(input.owner, t, t.signature === null ? null : (input.records.get(t.signature) ?? null)));
  const closed = new Map(transactions.flatMap((t) => t.closed.map((c) => [c.account, c.lamports] as const)));
  const sum = (values: readonly (bigint | null)[]) => values.reduce<bigint>((a, b) => a + (b ?? 0n), 0n);
  const reasons = new Map<string, string>(input.leftOut.map((l) => [l.account, l.reason]));
  for (const t of transactions) if (t.outcome !== 'confirmed') for (const account of t.accounts) reasons.set(account, t.explanation);
  const { present } = input;
  return {
    owner: input.owner,
    commitment: 'confirmed',
    transactions,
    closedAccounts: closed.size,
    grossReturnedLamports: sum([...closed.values()]),
    netChangeLamports: sum(transactions.map((t) => t.walletChangeLamports)),
    feeLamports: sum(transactions.map((t) => t.feeLamports)),
    complete: transactions.every((t) => t.verified || !(t.outcome === 'confirmed' || t.outcome === 'failed' || t.outcome === 'unresolved')),
    // Closed by one of these and there again (someone sent to it since) is not work left undone.
    undone: present === null ? null : [...new Set([...input.planned, ...input.leftOut.map((l) => l.account)])].filter((a) => present.has(a) && !closed.has(a)).map((account) => ({ account, reason: reasons.get(account) ?? NOT_REACHED })),
    balanceLamports: input.balanceLamports,
  };
}
