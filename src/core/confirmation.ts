// R1.7: what became of one signed transaction (planning/R17_DESIGN.md, decision 1). Pure. Decided against the expiry of what was
// SIGNED. The caller reads the block height first and then the status, so that "no status" covers every block up to that height.
import { EXECUTION } from './constants';

export interface SignatureStatus {
  readonly err: unknown;
  readonly confirmationStatus: 'processed' | 'confirmed' | 'finalized' | null;
  readonly confirmations: number | null;
}

export type Settlement =
  /** `expiredSeenAt`: past its expiry with no status, so it may have landed; it is never sent again from here on. */
  | { readonly kind: 'pending'; readonly expiredSeenAt: number | null }
  | { readonly kind: 'confirmed' }
  /** It ran and failed: nothing in it happened, and the fee was taken. */
  | { readonly kind: 'failed'; readonly error: unknown }
  /** It did not land and cannot any more: nothing happened, no fee. */
  | { readonly kind: 'expired' };

export const PENDING: Settlement = { kind: 'pending', expiredSeenAt: null };

export interface Observation {
  readonly status: SignatureStatus | null;
  readonly blockHeight: number;
  readonly lastValidBlockHeight: number;
  readonly nowMs: number;
}

export function observe(previous: Settlement, seen: Observation): Settlement {
  if (previous.kind !== 'pending') return previous;
  const { status } = seen;
  if (status) {
    // An old status can come without a level; no confirmation count then means finalized.
    const settled = status.confirmationStatus === 'confirmed' || status.confirmationStatus === 'finalized' || (status.confirmationStatus === null && status.confirmations === null);
    if (!settled) return previous;
    return status.err === null || status.err === undefined ? { kind: 'confirmed' } : { kind: 'failed', error: status.err };
  }
  if (previous.expiredSeenAt !== null) return seen.nowMs - previous.expiredSeenAt >= EXECUTION.recheckMs ? { kind: 'expired' } : previous;
  return seen.blockHeight > seen.lastValidBlockHeight ? { kind: 'pending', expiredSeenAt: seen.nowMs } : previous;
}

/** The same signed bytes may go out again: nothing is known of them and their blockhash is still good. */
export const mayResend = (settlement: Settlement, blockHeight: number, lastValidBlockHeight: number): boolean =>
  settlement.kind === 'pending' && settlement.expiredSeenAt === null && blockHeight <= lastValidBlockHeight;

/**
 * The last block height at which a signed transaction can land. If the wallet kept our blockhash it is the one that came with
 * it; if it put another, nothing tells that blockhash's height, so an upper bound from the height read after it signed.
 */
export function lastValidHeightOfSigned(input: { readonly signedBlockhash: string; readonly preparedBlockhash: string; readonly preparedLastValidBlockHeight: number; readonly heightAfterSigning: number }): number {
  if (input.signedBlockhash === input.preparedBlockhash) return input.preparedLastValidBlockHeight;
  return input.heightAfterSigning + EXECUTION.blockhashValidBlocks + EXECUTION.replacedBlockhashSlack;
}
