// R4.3: Jupiter's price impact before a sale (SPEC 4.6, GAP-16; planning/R43_DESIGN.md). Pure. The two endpoints say it with
// opposite signs, established from live answers (2026-12-07): `/order` gives a signed fraction, negative for a loss (the order
// client reads it); `/build` gives `priceImpactPct` as a fraction, POSITIVE for a loss. The worse of the two is used, and anything
// that cannot be read as a loss between nothing and everything is "unknown", which counts as above the threshold.
import { PRICE_IMPACT_CONFIRM_BPS, THRESHOLDS } from './constants';
import { div, fromInteger, lt, mul, roundHalfUp, sub, tryParseDecimal, ZERO, type Decimal } from './money';

const ONE = fromInteger(1n);
const THRESHOLD = div(fromInteger(BigInt(PRICE_IMPACT_CONFIRM_BPS)), fromInteger(10_000n));

/** The share lost, from 0 to under 1; null when it is not known. `order` is the order client's signed fraction. */
export function priceLoss(order: Decimal | null, build: string): Decimal | null {
  const built = tryParseDecimal(build);
  if (order === null || built === undefined || lt(built, ZERO) || !lt(built, ONE)) return null;
  const quoted = lt(order, ZERO) ? sub(ZERO, order) : ZERO;
  if (!lt(quoted, ONE)) return null;
  return lt(quoted, built) ? built : quoted;
}

/** More than 5 %, or not known. */
export const needsImpactConfirmation = (loss: Decimal | null): boolean => loss === null || lt(THRESHOLD, loss);

/** What the same amount would have fetched at the mid price, less what it fetches: output x i / (1 - i), half-up (SPEC 4.6). */
export function lostToImpact(outLamports: bigint, loss: Decimal): bigint {
  return BigInt(roundHalfUp(div(mul(fromInteger(outLamports), loss), sub(ONE, loss)), 0).toFixed());
}

/**
 * Whether the price has moved against the seller by more than one point from the figure they saw. Compared per unit, so that a sale
 * of part of the row's amount is checked too (a smaller sale should fetch no less per unit). A better price asks nothing.
 */
export function priceMovedAgainst(seen: { readonly amount: bigint; readonly outLamports: bigint }, now: { readonly amount: bigint; readonly outLamports: bigint }): boolean {
  return now.outLamports * seen.amount * 10_000n < seen.outLamports * now.amount * BigInt(10_000 - THRESHOLDS.priceMovedBps);
}

