// R1.8, browser side: reads what the receipt is made of (planning/R18_DESIGN.md). Each signature's record from the chain, which
// planned accounts are still there, and the balance now. A read that fails leaves a gap the receipt names; nothing is guessed.
import * as z from 'zod/mini';

import { EXECUTION } from '@core/constants';
import type { Sleep } from '@core/io';
import { tryParseU64 } from '@core/money';
import { buildReceipt, transactionRecordOf, type Receipt, type ReceiptInput, type TransactionRecord } from '@core/receipt';

import { ReadError, type RpcCall } from './account-reader';
import { readRows } from './plan-check';

const balanceAnswer = z.object({ value: z.nullable(z.string()) });

async function orNull<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof ReadError) return null;
    throw error;
  }
}

export async function readReceipt(
  input: Pick<ReceiptInput, 'owner' | 'transactions' | 'planned' | 'leftOut'>,
  deps: { readonly rpc: RpcCall; readonly sleep: Sleep },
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
  return buildReceipt({ ...input, records, present, balanceLamports: balance });
}
