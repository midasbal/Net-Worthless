// The only module that imports big.js (enforced by lint). Rule X1: token amounts are bigint raw units plus decimals;
// USD values and prices are `Decimal`. What a user could get or reclaim rounds DOWN; displayed gaps round half-up.
// Nothing here goes through a float: parsing takes strings, and a JSON double is converted through its shortest
// string form and flagged.
import Big from 'big.js';

import type { Brand } from './brand';

// An isolated constructor, so no other code can change these settings. DP only matters for division (40 places);
// plus, minus and times are exact. RM is round-down. Strict mode makes big.js throw on any Number it is handed.
const D = Big();
D.DP = 40;
D.RM = D.roundDown;
D.strict = true;

export type Decimal = Big;

export type MoneyErrorCode = 'invalid_decimal' | 'invalid_integer' | 'out_of_range' | 'invalid_decimals' | 'division_by_zero';

export class MoneyError extends Error {
  readonly code: MoneyErrorCode;
  constructor(code: MoneyErrorCode, message: string) {
    super(message);
    this.name = 'MoneyError';
    this.code = code;
  }
}

/** A value that came from a JSON double: its digits are what the shortest round-trip string says, not exact. */
export interface DoubleSourced {
  readonly value: Decimal;
  readonly doubleSourced: true;
}

export type Lamports = Brand<bigint, 'Lamports'>;
export type BaseUnits = Brand<bigint, 'BaseUnits'>;

/** A token amount: raw integer units and the mint's decimals. Never a float. */
export interface TokenAmount {
  readonly raw: BaseUnits;
  readonly decimals: number;
}

export const SOL_DECIMALS = 9;
export const U64_MAX = 18_446_744_073_709_551_615n;

const MAX_TEXT_LENGTH = 1100;
const MAX_EXPONENT = 1000;
const MAX_SHIFT = 1000;
const DECIMAL_TEXT = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const U64_TEXT = /^(?:0|[1-9]\d{0,19})$/;

export const ZERO: Decimal = new D(0n);

// ---- parsing -------------------------------------------------------------------------------------------------

/** Parses a plain or scientific-notation decimal string of any length (50+ digit strings included) exactly. */
export function parseDecimal(text: string): Decimal {
  if (typeof text !== 'string' || text.length === 0 || text.length > MAX_TEXT_LENGTH || !DECIMAL_TEXT.test(text)) {
    throw new MoneyError('invalid_decimal', 'not a decimal number');
  }
  const exponent = /[eE]([+-]?\d+)$/.exec(text)?.[1];
  if (exponent !== undefined && exponent.replace(/^[+-]/, '').replace(/^0+(?=\d)/, '').length > 4) {
    throw new MoneyError('out_of_range', 'exponent out of range');
  }
  const value = new D(text.startsWith('+') ? text.slice(1) : text);
  if (Math.abs(value.e) > MAX_EXPONENT) throw new MoneyError('out_of_range', 'exponent out of range');
  return value;
}

export function tryParseDecimal(text: string): Decimal | undefined {
  try {
    return parseDecimal(text);
  } catch (error) {
    if (error instanceof MoneyError) return undefined;
    throw error;
  }
}

/** A JSON double (candles, USD fields): converted through its shortest string form and flagged. */
export function fromJsonDouble(value: number): DoubleSourced {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new MoneyError('invalid_decimal', 'not a finite number');
  return { value: parseDecimal(String(value)), doubleSourced: true };
}

export function fromInteger(value: bigint): Decimal {
  return new D(value);
}

/** An unsigned 64-bit integer written as a decimal string (token program amounts, lamports). */
export function parseU64(text: string): bigint {
  if (typeof text !== 'string' || !U64_TEXT.test(text)) throw new MoneyError('invalid_integer', 'not an unsigned integer');
  const value = BigInt(text);
  if (value > U64_MAX) throw new MoneyError('out_of_range', 'above the unsigned 64-bit range');
  return value;
}

export function tryParseU64(text: string): bigint | undefined {
  try {
    return parseU64(text);
  } catch (error) {
    if (error instanceof MoneyError) return undefined;
    throw error;
  }
}

function checkU64(value: bigint): bigint {
  if (typeof value !== 'bigint' || value < 0n || value > U64_MAX) throw new MoneyError('out_of_range', 'outside the unsigned 64-bit range');
  return value;
}

export const lamports = (value: bigint): Lamports => checkU64(value) as Lamports;
export const baseUnits = (value: bigint): BaseUnits => checkU64(value) as BaseUnits;

function checkDecimals(decimals: number): number {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 255) throw new MoneyError('invalid_decimals', 'decimals must be an integer from 0 to 255');
  return decimals;
}

export function tokenAmount(raw: bigint, decimals: number): TokenAmount {
  return { raw: baseUnits(raw), decimals: checkDecimals(decimals) };
}

// ---- exact arithmetic -----------------------------------------------------------------------------------------

/** Multiplies by 10^places exactly (negative places divide), by moving the decimal exponent, not by dividing. */
export function shift10(value: Decimal, places: number): Decimal {
  if (!Number.isInteger(places) || Math.abs(places) > MAX_SHIFT) throw new MoneyError('out_of_range', 'shift out of range');
  return new D(`${value.toFixed()}e${places}`);
}

export const add = (a: Decimal, b: Decimal): Decimal => a.plus(b);
export const sub = (a: Decimal, b: Decimal): Decimal => a.minus(b);
export const mul = (a: Decimal, b: Decimal): Decimal => a.times(b);
export const sum = (values: readonly Decimal[]): Decimal => values.reduce(add, ZERO);

/** Division is the only inexact operation: the quotient is cut (rounded down) at 40 decimal places. */
export function div(a: Decimal, b: Decimal): Decimal {
  if (b.eq(ZERO)) throw new MoneyError('division_by_zero', 'division by zero');
  return a.div(b);
}

export const cmp = (a: Decimal, b: Decimal): -1 | 0 | 1 => a.cmp(b);
export const eq = (a: Decimal, b: Decimal): boolean => a.eq(b);
export const lt = (a: Decimal, b: Decimal): boolean => a.lt(b);
export const lte = (a: Decimal, b: Decimal): boolean => a.lte(b);
export const gt = (a: Decimal, b: Decimal): boolean => a.gt(b);
export const gte = (a: Decimal, b: Decimal): boolean => a.gte(b);
export const isZero = (a: Decimal): boolean => a.eq(ZERO);
export const isNegative = (a: Decimal): boolean => a.lt(ZERO);

export function isInteger(value: Decimal): boolean {
  return value.round(0, D.roundDown).eq(value);
}

/** raw units to a Decimal, exactly: raw × 10^-decimals. */
export function fromBaseUnits(raw: bigint, decimals: number): Decimal {
  return shift10(fromInteger(raw), -checkDecimals(decimals));
}

/**
 * The exact decimal value of an IEEE 754 double that was stored as data (a Token-2022 scaled-UI multiplier is 8 bytes of f64): the
 * bits are read, the value is mantissa x 2^exponent, written out in decimal with no rounding. No float arithmetic happens. NaN and
 * the infinities are refused.
 */
export function fromDoubleExact(value: number): Decimal {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, value);
  const bits = view.getBigUint64(0);
  const exponentBits = (bits >> 52n) & 0x7ffn;
  if (exponentBits === 0x7ffn) throw new MoneyError('out_of_range', 'not a finite number');
  const fraction = bits & ((1n << 52n) - 1n);
  if (exponentBits === 0n && fraction === 0n) return ZERO;
  const mantissa = exponentBits === 0n ? fraction : fraction | (1n << 52n);
  const exponent = (exponentBits === 0n ? 1n : exponentBits) - 1075n;
  const sign = bits >> 63n === 1n ? -1n : 1n;
  if (exponent >= 0n) return fromInteger(sign * (mantissa << exponent));
  const places = parseInt((-exponent).toString(), 10); // mantissa / 2^k = mantissa x 5^k / 10^k
  return shift10(fromInteger(sign * mantissa * 5n ** -exponent), -places);
}

// ---- rounding (X1) --------------------------------------------------------------------------------------------

/** Rounds toward negative infinity at `places` decimals: the direction for what a user could get or reclaim. */
export function floorTo(value: Decimal, places: number): Decimal {
  const cut = value.round(places, D.roundDown);
  return value.lt(ZERO) && !cut.eq(value) ? cut.minus(shift10(new D(1n), -places)) : cut;
}

/** Rounds to the nearest, halves away from zero: the direction for displayed gaps. */
export function roundHalfUp(value: Decimal, places: number): Decimal {
  return value.round(places, D.roundHalfUp);
}

/** A Decimal as raw units, floored. Throws when the value is negative or does not fit in 64 bits. */
export function toBaseUnitsFloor(value: Decimal, decimals: number): bigint {
  const raw = floorTo(shift10(value, checkDecimals(decimals)), 0);
  return checkU64(BigInt(raw.toFixed()));
}

// ---- the one formatter ----------------------------------------------------------------------------------------

export interface FormatOptions {
  /** Decimal places shown. */
  readonly places: number;
  /** 'down' for what a user could get or reclaim; 'half-up' for displayed gaps. */
  readonly rounding: 'down' | 'half-up';
  /** Thousands separators. Default true. */
  readonly group?: boolean;
  /** Drop trailing zeros (token amounts). Default false. */
  readonly trim?: boolean;
}

export function formatDecimal(value: Decimal, options: FormatOptions): string {
  const { places, rounding, group = true, trim = false } = options;
  const rounded = rounding === 'down' ? floorTo(value, places) : roundHalfUp(value, places);
  const negative = rounded.lt(ZERO);
  let text = rounded.abs().toFixed(places);
  if (trim && text.includes('.')) text = text.replace(/\.?0+$/, '');
  if (group) {
    const dot = text.indexOf('.');
    const whole = dot === -1 ? text : text.slice(0, dot);
    text = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (dot === -1 ? '' : text.slice(dot));
  }
  return negative ? `-${text}` : text;
}

/** A price to four significant figures (two decimals at least from $1 up): a small price never reads as $0.00. */
export function formatPriceUsd(value: Decimal): string {
  const places = Math.max(value.e >= 0 ? 2 : 0, 3 - value.e);
  const text = formatDecimal(value, { places, rounding: 'half-up', trim: value.e < 0 });
  // From $1 up, zeros beyond the cents say nothing.
  return `$${value.e < 0 ? text : text.replace(/(\.\d\d)(\d*?)0+$/, '$1$2')}`;
}

/** To so many significant figures, for a sum said as "about". */
export const roundSignificant = (value: Decimal, figures: number): Decimal => value.prec(figures, D.roundHalfUp);

export function formatUsd(value: Decimal, rounding: FormatOptions['rounding']): string {
  const text = formatDecimal(value, { places: 2, rounding });
  return text.startsWith('-') ? `-$${text.slice(1)}` : `$${text}`;
}
