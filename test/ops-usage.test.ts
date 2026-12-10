// R6.2: `pnpm ops:usage` reads the CoinGecko key's usage and warns at 50 % and 80 % of the monthly quota. The answer below is the real
// one read from GET /api/v3/key on 2026-12-11 (the key field names only; no key is in it). The network is a function here.
import { describe, expect, it } from 'vitest';

import { run } from '../scripts/ops/usage.mjs';
import { levelOf, parseKeyUsage, permille, report } from '../scripts/lib/usage.mjs';

const REAL = {
  plan: 'Other',
  rate_limit_request_per_minute: 500,
  monthly_call_credit: 500_000,
  current_total_monthly_calls: 1_128,
  current_remaining_monthly_calls: 498_872,
  api_key_rate_limit_request_per_minute: 500,
  api_key_monthly_call_credit: 500_000,
  api_key_current_total_monthly_calls: 1_128,
};
const KEY = 'CG-test-key-not-real-0123456789';
const usedOf = (used: number) => ({ ...REAL, current_total_monthly_calls: used, current_remaining_monthly_calls: 500_000 - used });

describe('reading the usage', () => {
  it('takes the real answer', () => {
    expect(parseKeyUsage(REAL)).toEqual({ plan: 'Other', perMinute: 500, credit: 500_000, used: 1_128, remaining: 498_872, keyUsed: 1_128 });
  });

  it.each([null, 'x', [], {}, { ...REAL, plan: 1 }, { ...REAL, monthly_call_credit: 0 }, { ...REAL, current_total_monthly_calls: -1 }, { ...REAL, current_total_monthly_calls: 1.5 }, { ...REAL, current_remaining_monthly_calls: 1 }])('an answer that is not the documented one is not believed: %j', (body) => {
    expect(parseKeyUsage(body)).toBeNull();
  });

  it('thresholds are 50 % and 80 %, in whole tenths, on the edge', () => {
    const level = (used: number) => levelOf(parseKeyUsage(usedOf(used))!);
    expect([level(0), level(249_999), level(250_000 - 1), level(250_000), level(399_999), level(400_000), level(500_000)]).toEqual([null, null, null, 50, 50, 80, 80]);
    expect(permille({ used: 1_128, credit: 500_000 })).toBe(2);
  });

  it('the report says what is used, what is left and what to do, with the exit code', () => {
    expect(report(parseKeyUsage(REAL)!)).toEqual({
      code: 0,
      lines: ['CoinGecko plan "Other": 500 requests a minute, 500,000 calls a month.', 'Used 1,128 of 500,000 this month (0.2 %); 498,872 left.', 'Below 50 %: nothing to do.'],
    });
    expect(report(parseKeyUsage(usedOf(250_000))!)).toMatchObject({ code: 1, lines: expect.arrayContaining(['WARNING: 50 % of the monthly quota is used (thresholds 50 % and 80 %).']) });
    expect(report(parseKeyUsage(usedOf(450_000))!)).toMatchObject({ code: 2, lines: expect.arrayContaining(['WARNING: 80 % of the monthly quota is used (thresholds 50 % and 80 %).']) });
    expect(report(parseKeyUsage({ ...usedOf(10_000), api_key_current_total_monthly_calls: 4_000 })!).lines).toContain("Of that, this key made 4,000; the rest is the account's other keys.");
  });
});

describe('the routine', () => {
  const answering = (status: number, body: string) => {
    const calls: { url: string; key: string | null }[] = [];
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      calls.push({ url: String(url), key: new Headers(init?.headers).get('x-cg-pro-api-key') });
      return new Response(body, { status });
    }) as typeof fetch;
    return { fetchImpl, calls };
  };

  it('makes one request, to the key endpoint, with the key in a header, and prints the report and the dashboard pointer', async () => {
    const { fetchImpl, calls } = answering(200, JSON.stringify(REAL));
    const result = await run({ key: KEY, fetchImpl });
    expect(calls).toEqual([{ url: 'https://pro-api.coingecko.com/api/v3/key', key: KEY }]);
    expect(result.code).toBe(0);
    expect(result.lines.at(-1)).toBe('Helius and Jupiter: dashboard only. Steps and alert thresholds: planning/R62_OPS.md.');
  });

  it('every failure is a fixed sentence with exit code 3, and the key is in none of them', async () => {
    const throwing = (async () => {
      throw new TypeError(`failed ${KEY}`);
    }) as unknown as typeof fetch;
    const cases = [await run({ key: undefined }), await run({ key: KEY, fetchImpl: throwing }), await run({ key: KEY, fetchImpl: answering(401, `bad ${KEY}`).fetchImpl }), await run({ key: KEY, fetchImpl: answering(200, `not json ${KEY}`).fetchImpl }), await run({ key: KEY, fetchImpl: answering(200, '{"plan":"x"}').fetchImpl })];
    expect(cases.map((c) => c.code)).toEqual([3, 3, 3, 3, 3]);
    expect(cases.flatMap((c) => c.lines).join('\n')).not.toContain(KEY);
    expect(cases.map((c) => c.lines[0])).toEqual([
      'COINGECKO_API_KEY is not set (run with node --env-file).',
      'CoinGecko could not be reached.',
      'CoinGecko answered HTTP 401 for the usage request.',
      'CoinGecko answered something that is not JSON.',
      'CoinGecko’s usage answer is not the documented one; no figure is guessed.',
    ]);
  });
});
