// The amount a user is shown for a Token-2022 mint with an interest-bearing or scaled-UI-amount extension (roadmap R1.1, SPEC A8).
// Computed from the raw amount, the extension's configuration and the injected clock in exact decimal arithmetic: no float is
// ever produced (the scaled-UI multiplier is read from its 8 bytes as the exact decimal it is; the interest factor is e^x summed
// as a series to 40 decimal places). The result is then cut to the mint's decimals the way the token program's amount-to-UI
// conversion does it: scaled UI amount truncates (rounds down), interest-bearing rounds to the nearest. The program works in f64,
// so its string can differ in the last places where a double cannot hold the product. Transactions and quotes use the raw amount.
import type { DisplayAmount } from './domain';
import { div, floorTo, fromBaseUnits, fromInteger, mul, roundHalfUp, ZERO, type Decimal, add, isNegative } from './money';
import type { MintExtensionData } from './solana';

/** Seconds in a year for the interest-bearing formula, as the token program defines it: 60 x 60 x 24 x 365.24, exactly 31,556,736. */
const SECONDS_PER_YEAR = 31_556_736n;
const BASIS_POINTS = 10_000n;
const WORKING_PLACES = 45;

const round = (value: Decimal): Decimal => roundHalfUp(value, WORKING_PLACES);

/** e^x for a Decimal x, to about 40 decimal places: halve until |x| <= 1/2, sum the series, square back. */
export function expDecimal(x: Decimal): Decimal {
  const two = fromInteger(2n);
  const limit = div(fromInteger(1n), two);
  let reduced = x;
  let squarings = 0;
  while ((isNegative(reduced) ? mul(reduced, fromInteger(-1n)) : reduced).gt(limit)) {
    reduced = div(reduced, two);
    squarings += 1;
  }
  let term = fromInteger(1n);
  let total = fromInteger(1n);
  for (let n = 1n; n < 80n; n += 1n) {
    term = round(div(mul(term, reduced), fromInteger(n)));
    total = add(total, term);
    if (term.eq(ZERO)) break;
  }
  for (let i = 0; i < squarings; i += 1) total = round(mul(total, total));
  return total;
}

const toSeconds = (ms: number): bigint => BigInt(Math.floor(ms / 1000));

/**
 * The display amount of `raw` units. `interestBearing` and `scaledUiAmount` are the mint's extensions (at most one is expected; both
 * present means the program's own rule is not ours to guess, so no derived value is produced).
 */
export function displayAmount(raw: bigint, decimals: number, mintExtensions: readonly MintExtensionData[], nowMs: number): DisplayAmount | null {
  const interest = mintExtensions.find((e) => e.kind === 'interestBearing');
  const scaled = mintExtensions.find((e) => e.kind === 'scaledUiAmount');
  if (interest && scaled) return null;
  if (!interest && !scaled) return { basis: 'raw', value: fromBaseUnits(raw, decimals), derived: false, at: nowMs };
  const plain = fromBaseUnits(raw, decimals);
  if (scaled?.kind === 'scaledUiAmount') {
    const multiplier = toSeconds(nowMs) >= scaled.newMultiplierEffectiveTimestamp ? scaled.newMultiplier : scaled.multiplier;
    return { basis: 'scaled-ui-amount', value: floorTo(mul(plain, multiplier), decimals), derived: true, at: nowMs };
  }
  if (interest?.kind === 'interestBearing') {
    const now = toSeconds(nowMs);
    const before = BigInt(interest.preUpdateAverageRate) * (interest.lastUpdateTimestamp - interest.initializationTimestamp);
    const sinceUpdate = now > interest.lastUpdateTimestamp ? now - interest.lastUpdateTimestamp : 0n; // a clock behind the last update adds nothing
    const after = BigInt(interest.currentRate) * sinceUpdate;
    const exponent = div(fromInteger(before + after), fromInteger(SECONDS_PER_YEAR * BASIS_POINTS));
    return { basis: 'interest-bearing', value: roundHalfUp(mul(plain, expDecimal(exponent)), decimals), derived: true, at: nowMs };
  }
  return null;
}
