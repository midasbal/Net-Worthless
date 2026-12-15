import { describe, expect, it } from 'vitest';

import {
  API,
  ATTRIBUTION,
  BATCH,
  BREAKER,
  EXAMPLE_WALLETS,
  IMAGE_HOSTS,
  INDEPENDENT_RPC_ORIGIN,
  MARKET_RECORD,
  PRICE_IMPACT_CONFIRM_BPS,
  PRIORITY_FEE_CAP_LAMPORTS,
  PRODUCT_NAME,
  SLIPPAGE_BPS,
  TAGLINE,
  THRESHOLDS,
  UPSTREAM,
  VERIFIED_TRANSFER_HOOK_PROGRAMS,
} from '@core/constants';

import { COINGECKO_API, HELIUS_ORIGIN } from '@server/upstream-origins';

import { loadFixture } from './support/fixtures';

interface CoinGeckoError {
  status?: { error_code?: number; error_message?: string };
}

// The classification of SPEC 11 expressed over the constants, to prove the data and the recorded 401 bodies agree.
function isCounted(status: number, body: CoinGeckoError): boolean {
  if (BREAKER.counted.statuses.some((s) => s === status)) return true;
  if (BREAKER.counted.statusRanges.some((r) => status >= r.from && status <= r.to)) return true;
  if (status !== 401) return false;
  const { errorCodes, messagePrefixes } = BREAKER.counted.authentication401;
  const code = body.status?.error_code;
  const message = body.status?.error_message ?? '';
  return (code !== undefined && errorCodes.some((c) => c === code)) || messagePrefixes.some((prefix) => message.startsWith(prefix));
}

function recordedBody(name: string): { status: number; body: CoinGeckoError } {
  const { status, body, bodyText } = loadFixture<CoinGeckoError>('coingecko', name).response;
  return { status, body: body ?? (JSON.parse(bodyText ?? '{}') as CoinGeckoError) };
}

describe('constants', () => {
  it('match the spec numbers', () => {
    expect({ PRODUCT_NAME, TAGLINE, THRESHOLDS, BATCH, MARKET_RECORD, SLIPPAGE_BPS }).toEqual({
      PRODUCT_NAME: 'Net Worthless',
      TAGLINE: 'Net worth, less the worthless.',
      THRESHOLDS: { dustUsd: '0.05', cardStoryUsd: '1', cardStoryBps: 1000, solCheckBps: 200, jupiterValueMaxUsd: '1000000000000', typedConsentUsd: '1', meaningfulDayUsd: '10', windowDays: 30, dormantAfterDays: 90, gateQuietDays: 90, peakWindowDays: 7, peakMinDays: 3, peakNearPercent: '10', evidenceGapBps: 300, priceMovedBps: 100, sizeLadderBps: [1000, 100], mintTailChars: 4 },
      BATCH: { maxClosesPerTransaction: 24, maxBurnClosePairsPerTransaction: 10, maxTransactionBytes: 1232, planningLimitBytes: 900, maxReplansPerRun: 2, computeLimitRatio: { numerator: 6, denominator: 5 }, maxSwapComputeUnits: 1_400_000, maxTransactionsPerWave: 8, loadedAccountsDataLimitBytes: 4_194_304 },
      MARKET_RECORD: { maxPoolsForGate: 6, maxPagesPerPool: 8, maxPagingCallsPerToken: 12, maxGateCallsPerToken: 7, maxGateEvaluationsPerRun: 12, maxDisplayCallsPerSession: 40, gateEvidenceCacheMs: 600_000, quoteCacheMs: 60_000, gateFreshMs: 60_000, ohlcvLimit: 1000, displayModePools: 2 },
      SLIPPAGE_BPS: { options: [50, 100, 300], default: 100 },
    });
    expect({ PRIORITY_FEE_CAP_LAMPORTS, PRICE_IMPACT_CONFIRM_BPS, INDEPENDENT_RPC_ORIGIN, IMAGE_HOSTS, VERIFIED_TRANSFER_HOOK_PROGRAMS }).toEqual({
      PRIORITY_FEE_CAP_LAMPORTS: { closeOrBurn: 50_000, swap: 500_000 },
      PRICE_IMPACT_CONFIRM_BPS: 500,
      INDEPENDENT_RPC_ORIGIN: 'https://solana-rpc.publicnode.com',
      IMAGE_HOSTS: ['coin-images.coingecko.com', 'assets.geckoterminal.com'],
      VERIFIED_TRANSFER_HOOK_PROGRAMS: [],
    });
    expect(UPSTREAM).toEqual({
      callDeadlineMs: 8_000,
      jitter: 0.25,
      coingecko: { timeoutMs: 10_000, perMinute: 450, burst: 30 },
      helius: { timeoutMs: 15_000, perSecond: 10, sendPerSecond: 1, maxAttempts: 5, baseMs: 1_000, capMs: 30_000 },
      jupiter: { origin: 'https://api.jup.ag', timeoutMs: 10_000, perSecond: 1, orderPacing: { documentedLimit: 30, documentedWindowMs: 60_000, resetMarginMs: 1_000, sentMarginMs: 250 }, orderMaxWaitMs: 70_000, priceIdsPerRequest: 50 },
      publicnode: { timeoutMs: 15_000, maxAccountsPerRead: 10 },
    });
    // The keyed upstreams' hosts are in server code only.
    expect(HELIUS_ORIGIN).toBe('https://mainnet.helius-rpc.com');
    expect(COINGECKO_API).toEqual({ origin: 'https://pro-api.coingecko.com', basePath: '/api/v3' });
    expect(BREAKER.probeIntervalMs).toBe(30_000);
    expect(BREAKER.consecutiveFailures).toBe(3);
    expect(BREAKER.windowMs).toBe(60_000);
    expect(ATTRIBUTION.coingecko).toEqual({ text: 'Powered by Coingecko API', url: 'https://www.coingecko.com/en/api/?utm_source=networthless&utm_medium=referral' });
    // The test wallet first; the recorded "tidy" wallet is no longer offered (one of its tokens is named with a slur).
    expect(EXAMPLE_WALLETS.map((w) => w.address)).toEqual([
      'HFMsAo7e8euZUpPr2bRPYj1GRwictFXoQUzQHVSZqcvX',
      '4mAeCBbUuRotXviibCCUQb6suij7fWoVv7sZvwvyG5XW',
      'PEwvWiXaDwAN5yDJ18AYn8y892U1KkdqRSwE1UfJzqi',
    ]);
  });

  it('the breaker data counts the recorded invalid-key and missing-key 401s and none of the others', () => {
    const counted = (name: string) => {
      const { status, body } = recordedBody(name);
      return isCounted(status, body);
    };
    expect(counted('error-401-invalid-key-fake')).toBe(true);
    expect(counted('error-401-missing-key')).toBe(true);
    expect(counted('error-401-plan-restriction-10005')).toBe(false);
    expect(counted('error-401-validation-holders-cap')).toBe(false);
    expect(counted('error-400-validation-per-page')).toBe(false);
    expect(counted('token-pools-unknown-404')).toBe(false);
    expect([403, 500, 503, 599].map((s) => isCounted(s, {}))).toEqual([true, true, true, true]);
    expect([400, 404, 429].map((s) => isCounted(s, {}))).toEqual([false, false, false]);
  });
});

describe('the server surface limits (R0.8, R0.10)', () => {
  it('the WAF rule per IP is the sum of the per-instance limits, so it catches only what crosses instances', () => {
    const sum = Object.values(API.perMinute).reduce((a, b) => a + b, 0);
    expect(API.wafPerMinutePerIp).toBeGreaterThanOrEqual(sum);
    expect(API.wafPerMinutePerIp).toBeLessThanOrEqual(sum * 1.25);
  });
});
