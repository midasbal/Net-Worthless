import { describe, expect, it } from 'vitest';

import { classifyCoinGeckoResponse, createBreaker } from '@core/breaker';
import { BREAKER } from '@core/constants';
import { backoffMs, createSingleFlight, createTokenBucket, withRetry } from '@core/flow';
import { JSON_SOURCE_ACCESS, parseJsonExact, sendOnce } from '@core/http';
import { safeImageUrl } from '@core/untrusted-text';
import { UpstreamError } from '@core/upstream-error';

import { loadFixture } from './support/fixtures';
import { START, testIo } from './support/upstream';

/** What the recorded answer says, as the classifier sees it. */
function recorded(name: string, isProbe = false) {
  const { status, body, bodyText } = loadFixture('coingecko', name).response;
  return classifyCoinGeckoResponse(status, body ?? JSON.parse(bodyText ?? 'null'), { isProbe });
}

describe('breaker classification (SPEC 11, against the recorded bodies)', () => {
  it('counts the recorded authentication failures: an invalid key (10002) and no key at all', () => {
    expect(recorded('error-401-invalid-key-fake')).toEqual({ kind: 'failure', code: 'unauthorized', counted: true });
    expect(recorded('error-401-missing-key')).toEqual({ kind: 'failure', code: 'unauthorized', counted: true });
  });

  it('never counts the plan restriction (10005), a validation 401, a 400, a 404 or a 429', () => {
    expect(recorded('error-401-plan-restriction-10005')).toEqual({ kind: 'failure', code: 'plan_restricted', counted: false });
    expect(recorded('error-401-validation-holders-cap')).toEqual({ kind: 'failure', code: 'validation', counted: false });
    expect(recorded('error-400-validation-per-page')).toEqual({ kind: 'failure', code: 'validation', counted: false });
    expect(recorded('token-pools-unknown-404')).toEqual({ kind: 'failure', code: 'not_found', counted: false });
    expect(classifyCoinGeckoResponse(429, {}, { isProbe: false })).toEqual({ kind: 'failure', code: 'rate_limited', counted: false });
  });

  it('counts 403 and 5xx, and counts an unrecognised 401 only when it answers the probe', () => {
    for (const status of [403, 500, 502, 503, 599]) expect(classifyCoinGeckoResponse(status, null, { isProbe: false })).toMatchObject({ counted: true });
    const strange = { status: { error_code: 4242, error_message: 'something new' } };
    expect(classifyCoinGeckoResponse(401, strange, { isProbe: false })).toEqual({ kind: 'failure', code: 'validation', counted: false });
    expect(classifyCoinGeckoResponse(401, strange, { isProbe: true })).toEqual({ kind: 'failure', code: 'unauthorized', counted: true });
    expect(classifyCoinGeckoResponse(200, {}, { isProbe: false })).toEqual({ kind: 'ok' });
  });
});

describe('breaker state machine', () => {
  const make = () => {
    const t = testIo([]);
    return { t, breaker: createBreaker(t.io) };
  };

  it('asks for the probe on the third consecutive counted failure inside the window, and opens only when the probe fails', () => {
    const { t, breaker } = make();
    expect(breaker.recordCountedFailure()).toBe(false);
    t.advance(10_000);
    expect(breaker.recordCountedFailure()).toBe(false);
    t.advance(10_000);
    expect(breaker.recordCountedFailure()).toBe(true);
    expect(breaker.isOpen()).toBe(false); // not open yet: the probe decides
    breaker.recordProbe(true);
    expect(breaker.isOpen()).toBe(false);
    expect(breaker.recordCountedFailure()).toBe(false); // the run of failures started again
    breaker.recordProbe(false);
    expect(breaker.isOpen()).toBe(true);
  });

  it('forgets failures older than the window, and a success ends the run', () => {
    const { t, breaker } = make();
    breaker.recordCountedFailure();
    breaker.recordCountedFailure();
    t.advance(BREAKER.windowMs + 1);
    expect(breaker.recordCountedFailure()).toBe(false);
    breaker.recordCountedFailure();
    breaker.recordSuccess();
    expect(breaker.recordCountedFailure()).toBe(false);
  });

  it('recovers through the probe after the interval, not before', () => {
    const { t, breaker } = make();
    breaker.recordProbe(false);
    expect(breaker.probeDue()).toBe(false);
    t.advance(BREAKER.probeIntervalMs - 1);
    expect(breaker.probeDue()).toBe(false);
    t.advance(1);
    expect(breaker.probeDue()).toBe(true);
    breaker.recordProbe(false);
    expect(breaker.probeDue()).toBe(false); // the interval starts again
    t.advance(BREAKER.probeIntervalMs);
    breaker.recordProbe(true);
    expect(breaker.isOpen()).toBe(false);
  });
});

describe('retry, limiting and coalescing', () => {
  it('backs off exponentially with jitter, capped', () => {
    const base = { baseMs: 1_000, capMs: 30_000, jitter: 0.25 };
    expect([1, 2, 3, 4, 5, 6].map((attempt) => backoffMs({ ...base, attempt, random: () => 0.5 }))).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 30_000]);
    expect(backoffMs({ ...base, attempt: 1, random: () => 0 })).toBe(750);
    expect(backoffMs({ ...base, attempt: 1, random: () => 1 })).toBe(1_250);
  });

  it('retries what the policy accepts, never past the deadline or the attempt cap, and passes other errors through', async () => {
    const t = testIo([]);
    let calls = 0;
    const flaky = (fail: number) => async () => {
      calls += 1;
      if (calls <= fail) throw new UpstreamError('x', 'unavailable');
      return 'done';
    };
    const options = { deadlineAt: START + 8_000, maxAttempts: 3, delayMs: () => 1_000 };
    expect(await withRetry(t.io, { ...options, run: flaky(2) })).toBe('done');
    expect(t.sleeps).toEqual([1_000, 1_000]);
    calls = 0;
    await expect(withRetry(t.io, { ...options, run: flaky(5) })).rejects.toMatchObject({ code: 'unavailable' });
    expect(calls).toBe(3);
    calls = 0;
    await expect(withRetry(t.io, { ...options, deadlineAt: t.clock.now + 500, run: flaky(5) })).rejects.toMatchObject({ code: 'unavailable' });
    expect(calls).toBe(1); // the wait would pass the deadline
    await expect(withRetry(t.io, { ...options, run: () => Promise.reject(new TypeError('bug')) })).rejects.toThrow(TypeError);
  });

  it('a token bucket lets a burst through, then paces, and gives up when the wait passes the deadline', async () => {
    const t = testIo([]);
    const bucket = createTokenBucket(t.io, { perSecond: 2, burst: 2 });
    expect(await bucket.acquire(START + 10_000)).toBe(true);
    expect(await bucket.acquire(START + 10_000)).toBe(true);
    expect(t.sleeps).toEqual([]);
    expect(await bucket.acquire(START + 10_000)).toBe(true);
    expect(t.sleeps).toEqual([500]);
    expect(await bucket.acquire(t.clock.now + 100)).toBe(false);
  });

  it('identical calls in flight share one promise; a later call starts a new one', async () => {
    const flight = createSingleFlight();
    let started = 0;
    const slow = () => {
      started += 1;
      return Promise.resolve(started);
    };
    const [a, b] = await Promise.all([flight('k', slow), flight('k', slow)]);
    expect(a).toBe(b);
    expect(started).toBe(1);
    await flight('k', slow);
    expect(started).toBe(2);
  });
});

describe('image URLs from an upstream (X4)', () => {
  it('accepts https URLs on the two CoinGecko image hosts only', () => {
    expect(safeImageUrl('https://coin-images.coingecko.com/coins/images/19793/large/Logo_200x200.png?1749835723')).not.toBeNull();
    expect(safeImageUrl('https://assets.geckoterminal.com/hxdp8vmr3glwgpo93uqvt43poaqs')).not.toBeNull();
    for (const bad of ['javascript:alert(1)', 'http://coin-images.coingecko.com/a.png', 'https://evil.example/a.png', 'https://coin-images.coingecko.com.evil.example/a.png', 'https://user:pw@coin-images.coingecko.com/a.png', 'https://coin-images.coingecko.com:8443/a.png', 'data:image/png;base64,AAAA', '//coin-images.coingecko.com/a.png', '', null, undefined, 42]) {
      expect(safeImageUrl(bad), String(bad)).toBeNull();
    }
  });
});

describe('the response size cap', () => {
  /** A body of `count` chunks of `chunk`, counting how many were asked for and whether the reader gave up. */
  function streamed(chunk: Uint8Array, count: number) {
    const seen = { pulled: 0, cancelled: false };
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (seen.pulled === count) return controller.close();
          seen.pulled += 1;
          controller.enqueue(chunk);
        },
        cancel() {
          seen.cancelled = true;
        },
      },
      { highWaterMark: 0 },
    );
    return { seen, io: { ...testIo([]).io, fetch: async () => new Response(body) } };
  }
  const send = (io: Parameters<typeof sendOnce>[0], maxBytes: number) => sendOnce(io, 'x', 'https://example.invalid/', {}, { timeoutMs: 1_000, maxBytes });

  it('stops reading at the first chunk past the cap instead of taking the whole body', async () => {
    const { seen, io } = streamed(new Uint8Array(400), 1_000);
    await expect(send(io, 1_000)).rejects.toMatchObject({ code: 'malformed_response', status: 200 });
    expect(seen).toEqual({ pulled: 3, cancelled: true });
  });

  it('counts bytes, not characters, and decodes a character split across chunks', async () => {
    const euro = new TextEncoder().encode('\u20ac'); // 3 bytes, 1 character
    await expect(send(streamed(euro, 400).io, 1_000)).rejects.toMatchObject({ code: 'malformed_response' }); // 400 characters, 1,200 bytes
    const split = streamed(euro.subarray(0, 1), 1);
    expect((await send(split.io, 1_000)).text).toBe('\ufffd'); // a cut character is replaced, as response.text() does
    let n = 0;
    const halves = new ReadableStream<Uint8Array>({ pull: (c) => (n === 2 ? c.close() : c.enqueue(n++ === 0 ? euro.subarray(0, 1) : euro.subarray(1))) });
    expect((await send({ ...testIo([]).io, fetch: async () => new Response(halves) }, 3)).text).toBe('\u20ac');
  });
});

describe('exact JSON integers (R1.1, GAP-13)', () => {
  const text = '{"a":9007199254740993,"b":18446744073709551615,"c":1.5,"d":[9007199254740991,-9007199254740993],"e":"18446744073709551615","f":1e30,"g":0}';

  it('this runtime gives a reviver the literal text of a number (Node 22: V8 12, Node 21 and later)', () => {
    expect(JSON_SOURCE_ACCESS).toBe(true);
  });

  it('an integer above 2^53 becomes a bigint from its text; every other value is what plain JSON.parse gives', () => {
    expect(parseJsonExact('x', text, 200)).toEqual({ a: 9_007_199_254_740_993n, b: 18_446_744_073_709_551_615n, c: 1.5, d: [9_007_199_254_740_991, -9_007_199_254_740_993n], e: '18446744073709551615', f: 1e30, g: 0 });
  });

  it('without source access nothing is converted: the unsafe numbers stay inexact doubles, for the readers to treat as unknown', () => {
    const parsed = parseJsonExact('x', text, 200, { sourceAccess: false }) as { a: number; b: number };
    expect(typeof parsed.a).toBe('number');
    expect(Number.isSafeInteger(parsed.a)).toBe(false);
    expect(Number.isSafeInteger(parsed.b)).toBe(false);
  });

  it('bad JSON is malformed_response with the status, and carries nothing from the text', () => {
    for (const exact of [true, false]) {
      let error: unknown;
      try {
        parseJsonExact('helius', '{"secret": api-key=abc', 502, { sourceAccess: exact });
      } catch (e) {
        error = e;
      }
      expect(error).toMatchObject({ code: 'malformed_response', status: 502 });
      expect(String((error as Error).message)).not.toContain('abc');
    }
  });
});
