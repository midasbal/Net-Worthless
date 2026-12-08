// R5.1: what a receipt needs to be rebuilt after a reload (planning/R51_DESIGN.md). Kept in the tab's session storage, which ends
// with the tab. It names transactions, never what became of a signed one, never an amount and never a sentence: those are read from
// the chain again. Read back as untrusted input: an edited record can add a line that says "never signed" or lose one, no more.
// Pure: the store is handed in.
import * as z from 'zod/mini';

import type { RecordStore } from './run-record';
import type { Purpose } from './solana';

export interface JournalEntry {
  /** Null for what was never signed. */
  readonly signature: string | null;
  readonly purpose: Purpose;
  readonly accounts: readonly string[];
  readonly lastValidBlockHeight: number | null;
  /** Why nothing was sent, as a code; null for a transaction that was. */
  readonly unsent: 'not-signed' | 'held' | 'refused' | null;
}

export interface Journal {
  /** Every account this session set out to close, burn from or left out. */
  readonly planned: readonly string[];
  readonly entries: readonly JournalEntry[];
}

export const RECEIPT_KEY = 'net-worthless.receipt.v1';
const MOST = { entries: 200, planned: 10_000, owners: 8 } as const;
const EMPTY: Journal = { planned: [], entries: [] };

const text = z.string().check(z.maxLength(128));
const entry = z.strictObject({
  signature: z.nullable(text),
  purpose: z.enum(['close', 'burn-close', 'swap']),
  accounts: z.array(text).check(z.maxLength(64)),
  lastValidBlockHeight: z.nullable(z.number()),
  unsent: z.nullable(z.enum(['not-signed', 'held', 'refused'])),
});
const journal = z.strictObject({ planned: z.array(text).check(z.maxLength(MOST.planned)), entries: z.array(entry).check(z.maxLength(MOST.entries)) });
const stored = z.strictObject({ version: z.literal(1), owners: z.record(text, journal) });

/** The same transaction: by signature, or for one never signed by what it would have touched. */
export const journalKey = (e: Pick<JournalEntry, 'signature' | 'accounts'>): string => e.signature ?? `unsigned:${e.accounts.join()}`;

export function createReceiptJournal(store: RecordStore) {
  const all = (): Record<string, Journal> => {
    try {
      const raw = store.getItem(RECEIPT_KEY);
      const parsed = raw === null ? null : z.safeParse(stored, JSON.parse(raw));
      return parsed?.success ? parsed.data.owners : {};
    } catch {
      return {};
    }
  };
  const write = (owner: string, change: (now: Journal) => Journal): void => {
    const owners = all();
    const next = change(owners[owner] ?? EMPTY);
    delete owners[owner]; // re-inserted last, so the oldest owner is the first to go
    owners[owner] = { planned: next.planned.slice(-MOST.planned), entries: next.entries.slice(-MOST.entries) };
    for (const old of Object.keys(owners).slice(0, -MOST.owners)) delete owners[old];
    try {
      store.setItem(RECEIPT_KEY, JSON.stringify({ version: 1, owners }));
    } catch {
      // No storage: the receipt then lasts as long as the page.
    }
  };
  return {
    read: (owner: string): Journal => all()[owner] ?? EMPTY,
    /** Adds or replaces entries (in the order first seen) and remembers what was planned. */
    add(owner: string, entries: readonly JournalEntry[], planned: readonly string[] = []): void {
      write(owner, (now) => {
        const byKey = new Map(now.entries.map((e) => [journalKey(e), e]));
        for (const e of entries) {
          const known = byKey.get(journalKey(e));
          byKey.set(journalKey(e), { ...e, accounts: [...e.accounts], lastValidBlockHeight: e.lastValidBlockHeight ?? known?.lastValidBlockHeight ?? null });
        }
        return { planned: [...new Set([...now.planned, ...planned])], entries: [...byKey.values()] };
      });
    },
    clear(): void {
      try {
        store.removeItem(RECEIPT_KEY);
      } catch {
        // Nothing of ours is left in a storage that cannot be written.
      }
    },
  };
}
