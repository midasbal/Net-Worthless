// R1.7: the local record of a run (planning/R17_DESIGN.md, decisions 4 and 7): which accounts were planned and which signed
// transactions are not yet known to have landed or not. It holds no transaction bytes, is read back as untrusted input, and can
// only ever make the app wait or leave something out.
import * as z from 'zod/mini';

import type { Purpose } from './solana';

export interface Pending {
  readonly signature: string;
  readonly purpose: Purpose;
  readonly accounts: readonly string[];
  /** What nothing else may touch while this is unresolved: its token accounts, and for a sale the mint. */
  readonly keys: readonly string[];
  readonly lastValidBlockHeight: number;
  /** When it was first seen past its expiry without a status; null if never. */
  readonly expiredSeenAt: number | null;
}

export interface OwnerRecord {
  readonly planned: readonly string[];
  readonly pending: readonly Pending[];
}

export const mintKey = (mint: string): string => `mint:${mint}`;
export const keysOf = (accounts: readonly string[], saleMint?: string): string[] => (saleMint === undefined ? [...accounts] : [...accounts, mintKey(saleMint)]);
export const isHeld = (pending: readonly Pending[], keys: readonly string[]): boolean => pending.some((p) => p.keys.some((k) => keys.includes(k)));

const text = z.string().check(z.maxLength(128));
const pending = z.strictObject({
  signature: text,
  purpose: z.enum(['close', 'burn-close', 'swap']),
  accounts: z.array(text),
  keys: z.array(text),
  lastValidBlockHeight: z.number(),
  expiredSeenAt: z.nullable(z.number()),
});
const record = z.strictObject({ version: z.literal(1), owners: z.record(text, z.strictObject({ planned: z.array(text), pending: z.array(pending) })) });

export interface RecordStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** What a storage refuses to write (private mode, full) is kept in memory, so the locks hold at least while the page is open. */
export function remembering(store: RecordStore): RecordStore {
  let unwritten: string | null | undefined;
  const keep = (value: string | null, write: () => void) => {
    try {
      write();
      unwritten = undefined;
    } catch (error) {
      unwritten = value;
      throw error;
    }
  };
  return {
    getItem: (key) => (unwritten !== undefined ? unwritten : store.getItem(key)),
    setItem: (key, value) => keep(value, () => store.setItem(key, value)),
    removeItem: (key) => keep(null, () => store.removeItem(key)),
  };
}

export const RECORD_KEY = 'net-worthless.run.v1';
const EMPTY: OwnerRecord = { planned: [], pending: [] };

function all(store: RecordStore): Record<string, OwnerRecord> {
  try {
    const text_ = store.getItem(RECORD_KEY);
    if (text_ === null) return {};
    const parsed = z.safeParse(record, JSON.parse(text_));
    return parsed.success ? parsed.data.owners : {};
  } catch {
    return {}; // unreadable storage or an edited record: as if there were none
  }
}

export const readRecord = (store: RecordStore, owner: string): OwnerRecord => all(store)[owner] ?? EMPTY;

/** Writes the owner's record, removing it when nothing is unresolved and `keep` is false. False when storage refused. */
export function writeRecord(store: RecordStore, owner: string, value: OwnerRecord, keep: boolean): boolean {
  const owners = all(store);
  if (value.pending.length === 0 && !keep) delete owners[owner];
  else owners[owner] = value;
  try {
    if (Object.keys(owners).length === 0) store.removeItem(RECORD_KEY);
    else store.setItem(RECORD_KEY, JSON.stringify({ version: 1, owners }));
    return true;
  } catch {
    return false;
  }
}

/** "You've already closed N accounts; M remain": what was planned, against what the chain still lists. */
export function resumeCounts(planned: readonly string[], present: ReadonlySet<string>): { readonly closed: number; readonly remaining: number } {
  const remaining = planned.filter((a) => present.has(a)).length;
  return { closed: planned.length - remaining, remaining };
}
