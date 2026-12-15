// How the view writes an amount of a token. Money is written by `core/money`; this only chooses how many places.
import { formatDecimal, formatPriceUsd, fromBaseUnits, fromInteger, lt, type Decimal } from '@core/money';

const ONE = fromInteger(1n);

export const tokenAmount = (value: Decimal): string => (lt(value, ONE) ? formatPriceUsd(value).slice(1) : formatDecimal(value, { places: 2, rounding: 'down', trim: true }));

const SOL_DECIMALS = 9;
/** Lamports as SOL, rounded down: what can be had is never rounded up. A fee takes more places than four to be seen. */
export const formatSol = (lamports: bigint, places = 4): string => formatDecimal(fromBaseUnits(lamports, SOL_DECIMALS), { places, rounding: 'down', trim: true });
