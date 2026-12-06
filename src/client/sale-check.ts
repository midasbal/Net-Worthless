// "Fails twice, the sale is blocked" (SPEC 4.6, decided with Gap 10): the independent check of a sale is attempted, and if
// the attempt fails for ANY reason (the independent RPC could not be reached or answered badly, or the verification found a
// violation) it is attempted once more, by the caller's closure, with a fresh build. A second failure blocks the sale with a
// plain message. There is no third attempt and no fallback to a weaker check, and a verification mismatch is never overridden.
import type { Verdict, Violation } from '@core/solana';
import { isUpstreamError } from '@core/upstream-error';

export const SALE_BLOCKED_MESSAGE = "Couldn't verify this sale right now. Please try again later.";

export type SaleCheck =
  | { readonly kind: 'verified' }
  | {
      readonly kind: 'blocked';
      readonly message: typeof SALE_BLOCKED_MESSAGE;
      /** Why each attempt failed: violation codes or an error name, never an address. */
      readonly attempts: readonly { readonly reason: 'violation' | 'error'; readonly codes: readonly string[] }[];
    };

/** `attempt` builds a fresh sale, reads the chain through the independent RPC and returns the verdict of `verifySale`. */
export async function checkSaleTwice(attempt: () => Promise<Verdict>): Promise<SaleCheck> {
  const failures: { reason: 'violation' | 'error'; codes: string[] }[] = [];
  for (let n = 1; n <= 2; n += 1) {
    try {
      const verdict = await attempt();
      if (verdict.ok) return { kind: 'verified' };
      failures.push({ reason: 'violation', codes: verdict.violations.map((v: Violation) => v.code) });
    } catch (error) {
      failures.push({ reason: 'error', codes: [isUpstreamError(error) ? error.code : error instanceof Error ? error.name : 'unknown'] });
    }
  }
  return { kind: 'blocked', message: SALE_BLOCKED_MESSAGE, attempts: failures };
}
