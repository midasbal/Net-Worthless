// R1.8, R5.1, browser side: reads what the receipt is made of (planning/R18_DESIGN.md, R51_DESIGN.md). Each signature's record from
// the chain; for one still unknown and without a record, its status and the block height; which planned accounts are still there;
// the balance now; and CoinGecko's names for what left. A read that fails leaves a gap the receipt names; nothing is guessed.
import * as z from 'zod/mini';

import { EXECUTION } from '@core/constants';
import type { Sleep } from '@core/io';
import { tryParseU64 } from '@core/money';
import { buildReceipt, transactionRecordOf, type Receipt, type ReceiptInput, type TransactionRecord, type TransactionReport } from '@core/receipt';
import type { UntrustedText } from '@core/untrusted-text';
import { OUTCOME_TEXT, RECEIPT_TEXT } from '@core/copy/run';

import { ReadError, type RpcCall } from './account-reader';
import { readRows } from './plan-check';

const balanceAnswer = z.object({ value: z.nullable(z.string()) });
const statusAnswer = z.object({ value: z.array(z.nullable(z.object({ err: z.unknown(), confirmationStatus: z.optional(z.nullable(z.string())) }))) });

export interface ReceiptDeps {
  readonly rpc: RpcCall;
  readonly sleep: Sleep;
  /** CoinGecko's symbols for these mints; absent or failing, the receipt names mints only. */
  readonly symbols?: (mints: readonly string[]) => Promise<ReadonlyMap<string, UntrustedText>>;
}

async function orNull<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof ReadError) return null;
    throw error;
  }
}

/**
 * What the network says now of the unknown ones that have no record: ran, failed, or (well past its last valid height, with no
 * status in its history) did not land. Anything less certain stays unknown.
 */
async function lookAgain(transactions: readonly TransactionReport[], records: ReadonlyMap<string, TransactionRecord>, lastValid: ReadonlyMap<string, number>, rpc: RpcCall): Promise<readonly TransactionReport[]> {
  const open = transactions.flatMap((t) => (t.outcome === 'unresolved' && t.signature !== null && !records.has(t.signature) ? [t.signature] : []));
  if (open.length === 0) return transactions;
  const found = await orNull(async () => {
    const height = z.safeParse(z.number(), await rpc({ method: 'getBlockHeight' }));
    const statuses = z.safeParse(statusAnswer, await rpc({ method: 'getSignatureStatuses', signatures: open }));
    return height.success && statuses.success && statuses.data.value.length === open.length ? { height: height.data, statuses: statuses.data.value } : null;
  });
  if (!found) return transactions;
  return transactions.map((t) => {
    const at = t.signature === null ? -1 : open.indexOf(t.signature);
    if (at === -1) return t;
    const status = found.statuses[at];
    const until = lastValid.get(t.signature!);
    if (status && (status.confirmationStatus === 'confirmed' || status.confirmationStatus === 'finalized')) {
      const failed = status.err !== null && status.err !== undefined;
      return { ...t, outcome: failed ? ('failed' as const) : ('confirmed' as const), explanation: failed ? RECEIPT_TEXT.failedNotRead : RECEIPT_TEXT.figuresNotRead };
    }
    return !status && until !== undefined && found.height > until + EXECUTION.receiptExpiryBlocks ? { ...t, outcome: 'expired' as const, explanation: OUTCOME_TEXT.expired } : t;
  });
}

export async function readReceipt(
  input: Pick<ReceiptInput, 'owner' | 'transactions' | 'planned' | 'leftOut' | 'unexplained'> & { readonly lastValid?: ReadonlyMap<string, number> },
  deps: ReceiptDeps,
  /** Records already read, by signature: filled here, and never asked for twice. */
  records: Map<string, TransactionRecord> = new Map(),
): Promise<Receipt> {
  for (const { signature, outcome } of input.transactions) {
    if (signature === null || records.has(signature)) continue;
    // One that ran has a record, perhaps a moment late; any other signature is asked for once, in case it did land.
    const tries = outcome === 'confirmed' || outcome === 'failed' ? EXECUTION.receiptReads : 1;
    for (let attempt = 1; attempt <= tries; attempt += 1) {
      const read = await orNull(async () => transactionRecordOf(await deps.rpc({ method: 'getTransaction', signature }), signature));
      if (read) {
        records.set(signature, read);
        break;
      }
      if (attempt < tries) await deps.sleep(EXECUTION.receiptReadMs);
    }
  }
  const wanted = [...new Set([...input.planned, ...input.leftOut.map((l) => l.account)])];
  const present = await orNull(async () => new Set([...(await readRows(deps.rpc, wanted))].flatMap(([address, row]) => (row ? [address] : []))));
  const balance = await orNull(async () => {
    const parsed = z.safeParse(balanceAnswer, await deps.rpc({ method: 'getBalance', owner: input.owner }));
    return parsed.success ? (tryParseU64(parsed.data.value ?? '') ?? null) : null;
  });
  const { lastValid, ...rest } = input;
  const transactions = await lookAgain(input.transactions, records, lastValid ?? new Map(), deps.rpc);
  const built = buildReceipt({ ...rest, transactions, records, present, balanceLamports: balance });
  const mints = [...new Set(built.transactions.flatMap((t) => [...t.burned, ...t.sold].map((a) => a.mint)))];
  if (mints.length === 0 || !deps.symbols) return built;
  const symbols = await orNull(() => deps.symbols!(mints));
  return symbols ? buildReceipt({ ...rest, transactions, records, present, balanceLamports: balance, symbols }) : built;
}
