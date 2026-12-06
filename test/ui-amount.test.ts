// R1.1 / SPEC A8: the amount shown for an interest-bearing or scaled-UI-amount mint, in exact decimal arithmetic. The expected values
// are written out from the definitions; floats appear only as an independent cross-check in the test.
import { describe, expect, it } from 'vitest';

import { fromDoubleExact, MoneyError, parseDecimal } from '@core/money';
import type { MintExtensionData } from '@core/solana';
import { displayAmount, expDecimal } from '@core/ui-amount';

const D = (text: string) => parseDecimal(text);
const SPY = 31_556_736n; // 60 x 60 x 24 x 365.24
const NOW_S = 1_800_000_000n;
const NOW = 1_800_000_000_000;
const scaled = (multiplier: string, next: string, effective: bigint): MintExtensionData => ({ kind: 'scaledUiAmount', authority: null, multiplier: D(multiplier), newMultiplierEffectiveTimestamp: effective, newMultiplier: D(next) });
const interest = (o: { init: bigint; pre: number; last: bigint; current: number }): MintExtensionData => ({ kind: 'interestBearing', rateAuthority: null, initializationTimestamp: o.init, preUpdateAverageRate: o.pre, lastUpdateTimestamp: o.last, currentRate: o.current });

describe('doubles written out exactly', () => {
  it.each([
    [1.5, '1.5'],
    [0.5, '0.5'],
    [1, '1'],
    [-2.25, '-2.25'],
    [0.1, '0.1000000000000000055511151231257827021181583404541015625'],
    [1e21, '1000000000000000000000'],
    [123456789.125, '123456789.125'],
  ])('%s is exactly %s', (value, expected) => {
    expect(fromDoubleExact(value).toFixed()).toBe(expected);
  });

  it('zero is zero, and NaN and the infinities are refused', () => {
    expect(fromDoubleExact(0).toFixed()).toBe('0');
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) expect(() => fromDoubleExact(bad)).toThrow(MoneyError);
  });
});

describe('e^x to 40 places', () => {
  it.each([
    ['0', '1.000000000000000000000000000000'],
    ['1', '2.718281828459045235360287471352'],
    ['-1', '0.367879441171442321595523770161'],
    ['0.1', '1.105170918075647624811707826490'],
    ['2', '7.389056098930650227230427460575'],
  ])('e^%s is %s to 30 places', (x, expected) => {
    expect(expDecimal(D(x)).toFixed(30)).toBe(expected);
  });

  it('agrees with the double exp to 12 significant digits over the range a rate and a time can reach, positive and negative', () => {
    for (const x of [-20, -3.3, -0.5, 0.01, 0.5, 1.7, 5, 12.25, 30]) {
      const exact = expDecimal(D(String(x)));
      const reference = Math.exp(x);
      expect(Math.abs(Number(exact.toFixed()) / reference - 1), String(x)).toBeLessThan(1e-12);
    }
  });
});

describe('display amount', () => {
  it('a plain mint is raw / 10^decimals, exact and not derived', () => {
    expect(displayAmount(123_456_789n, 6, [], NOW)).toEqual({ basis: 'raw', value: D('123.456789'), derived: false, at: NOW });
    expect(displayAmount(18_446_744_073_709_551_615n, 9, [], NOW)?.value.toFixed()).toBe('18446744073.709551615');
    expect(displayAmount(0n, 6, [], NOW)?.value.toFixed()).toBe('0');
  });

  it('scaled UI amount: raw x multiplier / 10^decimals with the multiplier in force now, marked derived', () => {
    expect(displayAmount(123_456_789n, 6, [scaled('1.5', '2', NOW_S + 1n)], NOW)).toMatchObject({ basis: 'scaled-ui-amount', value: D('185.1851835'), derived: true, at: NOW });
    expect(displayAmount(123_456_789n, 6, [scaled('1.5', '2', NOW_S)], NOW)?.value.toFixed()).toBe('246.913578'); // the new multiplier applies from its timestamp
    expect(displayAmount(123_456_789n, 6, [scaled('1.5', '2', NOW_S - 100n)], NOW)?.value.toFixed()).toBe('246.913578');
    expect(displayAmount(1n, 0, [scaled('0.1000000000000000055511151231257827021181583404541015625', '1', NOW_S + 1n)], NOW)?.value.toFixed()).toBe('0.1000000000000000055511151231257827021181583404541015625');
  });

  it("matches the RPC's own uiAmountString for a real tokenized-stock account (NVDAx, read 2026-12-07: raw 2348431702435, 8 decimals, multiplier 1.0017.. until 1796175000, then 1.00282.. which is in force)", () => {
    const next = '1.002820094544666584823744415189139544963836669921875'; // the stored double, exactly
    const shown = displayAmount(2_348_431_702_435n, 8, [scaled('1.0017011968010740563528315760777331888675689697265625', next, 1_796_175_000n)], 1_796_601_600_000);
    expect(shown?.value.round(8, 0).toFixed()).toBe('23550.54501867'); // the RPC said "23550.54501867"
    expect(shown?.value.toFixed().startsWith('23550.54501867559003')).toBe(true); // the exact product, which the chain's f64 string truncates to 8 places
  });

  it('interest-bearing: zero rates change nothing; a year at 10 % is e^0.1; the average rate and the current rate add', () => {
    expect(displayAmount(1_000_000n, 6, [interest({ init: 0n, pre: 0, last: 0n, current: 0 })], NOW)?.value.toFixed()).toBe('1');
    const tenPercent = displayAmount(1_000_000_000n, 9, [interest({ init: NOW_S - SPY, pre: 0, last: NOW_S - SPY, current: 1_000 })], NOW);
    expect(tenPercent).toMatchObject({ basis: 'interest-bearing', derived: true, at: NOW });
    expect(tenPercent?.value.toFixed(30).startsWith('1.105170918075647624811707826490')).toBe(true);
    // 5 % over the first year and 10 % over the next: e^(0.05 + 0.1) = e^0.15
    const both = displayAmount(1_000_000_000n, 9, [interest({ init: NOW_S - 2n * SPY, pre: 500, last: NOW_S - SPY, current: 1_000 })], NOW);
    expect(both?.value.toFixed(30).startsWith('1.161834242728283')).toBe(true);
    expect(Math.abs(Number(both?.value.toFixed()) - Math.exp(0.15))).toBeLessThan(1e-12);
  });

  it('interest-bearing with a negative rate shrinks the amount, and a clock behind the last update adds nothing', () => {
    const negative = displayAmount(1_000_000_000n, 9, [interest({ init: NOW_S - SPY, pre: 0, last: NOW_S - SPY, current: -1_000 })], NOW);
    expect(Number(negative?.value.toFixed())).toBeCloseTo(Math.exp(-0.1), 12);
    const behind = displayAmount(1_000_000_000n, 9, [interest({ init: 0n, pre: 0, last: NOW_S + 1_000_000n, current: 32_767 })], NOW);
    expect(behind?.value.toFixed()).toBe('1');
  });

  it('both extensions on one mint are not ours to guess: no derived value', () => {
    expect(displayAmount(5n, 0, [scaled('1', '1', 0n), interest({ init: 0n, pre: 0, last: 0n, current: 0 })], NOW)).toBeNull();
  });

  it('never produces a float: a derived value carries more than 15 significant digits where the math needs them', () => {
    const v = displayAmount(999_999_999_999n, 9, [interest({ init: NOW_S - SPY, pre: 0, last: NOW_S - SPY, current: 1_000 })], NOW)?.value.toFixed() ?? '';
    expect(v.replace('.', '').length).toBeGreaterThan(30);
  });
});
