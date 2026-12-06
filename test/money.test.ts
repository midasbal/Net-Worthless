import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  fromBaseUnits,
  fromJsonDouble,
  floorTo,
  formatDecimal,
  formatUsd,
  div,
  mul,
  MoneyError,
  parseDecimal,
  parseU64,
  roundHalfUp,
  shift10,
  toBaseUnitsFloor,
  tryParseDecimal,
  U64_MAX,
  baseUnits,
  tokenAmount,
} from '@core/money';

import { loadFixture } from './support/fixtures';

interface AccountsBody {
  result: { value: { account: { data: { parsed: { info: { tokenAmount: { amount: string; decimals: number; uiAmountString: string } } } } } }[] };
}
interface PriceBody {
  data: { attributes: { token_prices: Record<string, string> } };
}

const accountAmounts = ['accounts-spam-heavy-spl', 'accounts-spam-heavy-token2022', 'accounts-tidy-spl', 'accounts-tidy-token2022'].flatMap((name) =>
  (loadFixture<AccountsBody>('helius', name).response.body?.result.value ?? []).map((a) => a.account.data.parsed.info.tokenAmount),
);
const text = (value: ReturnType<typeof parseDecimal>) => value.toFixed();

describe('exact money arithmetic on recorded values', () => {
  it('every real token amount (423 accounts) round-trips raw units to a Decimal and back, and prints as the node\'s own uiAmountString', () => {
    expect(accountAmounts.length).toBeGreaterThan(400);
    for (const { amount, decimals, uiAmountString } of accountAmounts) {
      const raw = parseU64(amount);
      const value = fromBaseUnits(raw, decimals);
      expect(toBaseUnitsFloor(value, decimals)).toBe(raw);
      expect(formatDecimal(value, { places: decimals, rounding: 'down', group: false, trim: true })).toBe(uiAmountString);
    }
  });

  it('values the $21,019 phantom holding exactly and rounds each way', () => {
    const balance = fromBaseUnits(17_395_773_569n, 6);
    const price = parseDecimal(loadFixture<PriceBody>('coingecko', 'token-price-inactive-source').response.body?.data.attributes.token_prices['BBHxdVbZTKUWTBqQErdv1tSDdUnYcQX5uoH7KvnDto5x'] ?? '');
    const value = mul(balance, price);
    expect(text(value)).toBe('21019.3187335391175851');
    expect(formatUsd(value, 'down')).toBe('$21,019.31');
    expect(formatUsd(value, 'half-up')).toBe('$21,019.32');
  });

  it('handles 0-decimal tokens and amounts above 2^53', () => {
    expect(text(fromBaseUnits(5n, 0))).toBe('5');
    expect(formatDecimal(fromBaseUnits(1_234_567n, 0), { places: 0, rounding: 'down' })).toBe('1,234,567');
    const max = fromBaseUnits(U64_MAX, 6);
    expect(text(max)).toBe('18446744073709.551615');
    expect(toBaseUnitsFloor(max, 6)).toBe(U64_MAX);
    expect(tokenAmount(2n ** 53n + 1n, 9).raw).toBe(9_007_199_254_740_993n);
    expect(() => baseUnits(U64_MAX + 1n)).toThrow(MoneyError);
    expect(() => toBaseUnitsFloor(parseDecimal('-1'), 6)).toThrow(MoneyError);
  });

  it('parses 50+ digit and scientific-notation strings from the recorded and hostile fixtures without loss', () => {
    const long = '0.0033748175871644473320501879643805157662807239775896438712790504';
    expect(text(parseDecimal(long))).toBe(long);
    expect(text(parseDecimal('340282366920938463463374607431768211455.123'))).toBe('340282366920938463463374607431768211455.123');
    expect(text(parseDecimal('1.2e-7'))).toBe('0.00000012');
    expect(text(parseDecimal('+1E3'))).toBe('1000');
    expect(text(shift10(parseDecimal('1e400'), -400))).toBe('1');
    for (const bad of ['', ' 1', '1 ', 'NaN', 'Infinity', '0x10', '1,5', '1e', '.', '--1', '1e999999', '1e-99999999999']) {
      expect(tryParseDecimal(bad), JSON.stringify(bad)).toBeUndefined();
    }
    expect(() => parseDecimal('9'.repeat(2000))).toThrow(MoneyError);
    for (const bad of ['', '-1', '1.5', '1e3', '007', '18446744073709551616']) expect(() => parseU64(bad), bad).toThrow(MoneyError);
  });

  it('converts JSON doubles through their shortest string form and flags them', () => {
    const sum = fromJsonDouble(0.1 + 0.2);
    expect(text(sum.value)).toBe('0.30000000000000004');
    expect(sum.doubleSourced).toBe(true);
    expect(text(fromJsonDouble(0.000035465033844006604).value)).toBe('0.000035465033844006604');
    expect(text(fromJsonDouble(1e21).value)).toBe('1000000000000000000000');
    expect(fromJsonDouble(1.7976931348623157e308).value.toFixed().length).toBe(309);
    expect(() => fromJsonDouble(Number.NaN)).toThrow(MoneyError);
    expect(() => fromJsonDouble(Number.POSITIVE_INFINITY)).toThrow(MoneyError);
  });

  it('rounds what a user could get down and displayed gaps half-up, for negatives too', () => {
    expect(text(floorTo(parseDecimal('2.999999'), 2))).toBe('2.99');
    expect(text(floorTo(parseDecimal('-2.001'), 2))).toBe('-2.01');
    expect(text(roundHalfUp(parseDecimal('2.005'), 2))).toBe('2.01');
    expect(text(roundHalfUp(parseDecimal('-2.5'), 0))).toBe('-3');
    expect(formatDecimal(parseDecimal('-0.001'), { places: 2, rounding: 'half-up' })).toBe('0.00');
    expect(formatDecimal(parseDecimal('1234567.8'), { places: 3, rounding: 'down', trim: true })).toBe('1,234,567.8');
    expect(text(div(parseDecimal('1'), parseDecimal('3')))).toBe(`0.${'3'.repeat(40)}`);
    expect(() => div(parseDecimal('1'), parseDecimal('0'))).toThrow(MoneyError);
  });

  it('property: raw units survive Decimal and back; shifts are exact; floor never overstates and half-up stays within half a unit', () => {
    const raw = fc.bigInt({ min: 0n, max: U64_MAX });
    const decimals = fc.integer({ min: 0, max: 40 });
    fc.assert(
      fc.property(raw, decimals, (value, places) => {
        const d = fromBaseUnits(value, places);
        expect(toBaseUnitsFloor(d, places)).toBe(value);
        expect(text(shift10(shift10(d, places), -places))).toBe(text(d));
        expect(text(shift10(fromBaseUnits(value, 0), -places))).toBe(text(d));
      }),
    );
    fc.assert(
      fc.property(raw, decimals, fc.integer({ min: 0, max: 12 }), (value, places, shown) => {
        const d = fromBaseUnits(value, places);
        const half = shift10(parseDecimal('0.5'), -shown);
        expect(floorTo(d, shown).lte(d)).toBe(true);
        expect(d.minus(floorTo(d, shown)).lt(shift10(parseDecimal('1'), -shown))).toBe(true);
        expect(roundHalfUp(d, shown).minus(d).abs().lte(half)).toBe(true);
      }),
    );
  });
});
