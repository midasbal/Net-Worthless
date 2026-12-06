import { describe, expect, it } from 'vitest';

import type { Io } from '@core/io';

import { fixedClock } from './support/clock';
import { loadFixture } from './support/fixtures';
import { replayFetch } from './support/replay-fetch';

describe('injected fetch and clock', () => {
  it('replays a recorded upstream response through the Fetch type', async () => {
    const fixture = loadFixture<{ error: string }>('jupiter', 'order-quote-only-unroutable-400');
    const io: Io = { fetch: replayFetch(fixture), clock: fixedClock(Date.parse('2026-12-06T12:00:00Z')) };
    const res = await io.fetch('https://api.jup.ag/swap/v2/order');
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: 'Failed to get quotes' });
    expect(io.clock.now()).toBe(1_796_558_400_000);
  });

  it('replays a malformed body as text so parsers can be tested against it', async () => {
    const res = await replayFetch(loadFixture('helius', 'hostile-accounts-malformed-json'))('https://example.invalid/');
    await expect(res.json()).rejects.toThrow();
  });
});
