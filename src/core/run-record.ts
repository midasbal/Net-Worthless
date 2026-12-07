// R1.7, R1.8: the local record of a run (planning/R17_DESIGN.md, R18_DESIGN.md): which accounts were planned, every transaction
// signed in it, and which of those are not yet known to have landed or not. It holds no transaction bytes, is read back as
// untrusted input, and can only ever make the app wait or leave something out. Other tabs of the same browser are told of every
// lock at once. Pure: storage and channel are handed in.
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
  /** Every transaction signed in this run, settled or not: what a receipt is made from after a reload. */
  readonly sent: readonly Pending[];
  /** The unresolved ones: the locks. */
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
const ownerRecord = z.strictObject({ planned: z.array(text), sent: z.array(pending), pending: z.array(pending) });
const record = z.strictObject({ version: z.literal(1), owners: z.record(text, ownerRecord) });
const message = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('hold'), owner: text, pending: z.array(pending) }),
  z.strictObject({ kind: z.literal('release'), owner: text, signature: text }),
  /** A tab that just opened asks what the others hold. */
  z.strictObject({ kind: z.literal('ask') }),
]);

export interface RecordStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** The other tabs of this browser (a BroadcastChannel): what one posts, the others hear; never itself. */
export interface TabChannel {
  post(message: unknown): void;
  listen(handler: (message: unknown) => void): void;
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
const EMPTY: OwnerRecord = { planned: [], sent: [], pending: [] };

function all(store: RecordStore): Record<string, OwnerRecord> {
  try {
    const stored = store.getItem(RECORD_KEY);
    if (stored === null) return {};
    const parsed = z.safeParse(record, JSON.parse(stored));
    return parsed.success ? parsed.data.owners : {};
  } catch {
    return {}; // unreadable storage or an edited record: as if there were none
  }
}

export const readRecord = (store: RecordStore, owner: string): OwnerRecord => all(store)[owner] ?? EMPTY;

/** Writes the owner's record, or removes it for `null`. False when storage refused. */
function writeRecord(store: RecordStore, owner: string, value: OwnerRecord | null): boolean {
  const owners = all(store);
  if (value === null) delete owners[owner];
  else owners[owner] = value;
  try {
    if (Object.keys(owners).length === 0) store.removeItem(RECORD_KEY);
    else store.setItem(RECORD_KEY, JSON.stringify({ version: 1, owners }));
    return true;
  } catch {
    return false;
  }
}

/** The record and the locks as one tab sees them: its storage, and what the other tabs have told it. */
export function createLedger(store: RecordStore, channel: TabChannel | null, changed: () => void = () => {}) {
  const storage = remembering(store);
  /** Locks other tabs told us of, by signature: they hold even if our storage does not show them. */
  const elsewhere = new Map<string, { readonly owner: string; readonly pending: Pending }>();
  const wrote = new Set<string>();
  const post = (value: z.infer<typeof message>) => {
    try {
      channel?.post(value);
    } catch {
      // A closed channel: storage still carries it.
    }
  };
  const asWire = (p: Pending) => ({ ...p, accounts: [...p.accounts], keys: [...p.keys] });
  const read = (owner: string): OwnerRecord => readRecord(storage, owner);

  channel?.listen((heard) => {
    const parsed = z.safeParse(message, heard);
    if (!parsed.success) return;
    const m = parsed.data;
    if (m.kind === 'ask') {
      for (const owner of wrote) {
        const held = read(owner).pending;
        if (held.length > 0) post({ kind: 'hold', owner, pending: held.map(asWire) });
      }
      return;
    }
    if (m.kind === 'hold') for (const p of m.pending) elsewhere.set(p.signature, { owner: m.owner, pending: p });
    else elsewhere.delete(m.signature);
    changed();
  });
  post({ kind: 'ask' });

  return {
    read,
    /** Every unresolved transaction known for this owner, from this tab or another. */
    locks(owner: string): readonly Pending[] {
      const mine = read(owner).pending;
      const known = new Set(mine.map((p) => p.signature));
      return [...mine, ...[...elsewhere.values()].filter((e) => e.owner === owner && !known.has(e.pending.signature)).map((e) => e.pending)];
    },
    /** Records and announces signed transactions. False when storage refused (they are then held in memory only). */
    hold(owner: string, held: readonly Pending[], planned: readonly string[]): boolean {
      const now = read(owner);
      wrote.add(owner);
      const written = writeRecord(storage, owner, { planned: [...new Set([...now.planned, ...planned])], sent: [...now.sent, ...held], pending: [...now.pending, ...held] });
      if (held.length > 0) post({ kind: 'hold', owner, pending: held.map(asWire) });
      return written;
    },
    /** Replaces a lock with `next`, or releases it for `null`. */
    update(owner: string, signature: string, next: Pending | null): void {
      const now = read(owner);
      wrote.add(owner);
      writeRecord(storage, owner, { ...now, pending: now.pending.flatMap((p) => (p.signature !== signature ? [p] : next ? [next] : [])) });
      if (next) {
        if (elsewhere.has(signature)) elsewhere.set(signature, { owner, pending: next });
        post({ kind: 'hold', owner, pending: [asWire(next)] });
      }
      else {
        elsewhere.delete(signature);
        post({ kind: 'release', owner, signature });
      }
    },
    /** Removes the owner's record once nothing is unresolved. */
    tidy(owner: string): void {
      if (read(owner).pending.length === 0) writeRecord(storage, owner, null);
    },
    clear(): void {
      try {
        storage.removeItem(RECORD_KEY);
      } catch {
        // A storage that cannot be written holds nothing of ours; the copy in memory is cleared.
      }
    },
  };
}

/** "You've already closed N accounts; M remain": what was planned, against what the chain still lists. */
export function resumeCounts(planned: readonly string[], present: ReadonlySet<string>): { readonly closed: number; readonly remaining: number } {
  const remaining = planned.filter((a) => present.has(a)).length;
  return { closed: planned.length - remaining, remaining };
}
