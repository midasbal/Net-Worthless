// R2.3 live (test:live), carry-over b: the holding Jupiter could not fill at once in R2.2 (EPCT in 4mAeCB), through the
// product's planner, scheduler and keyless client. Its CoinGecko reading is the recorded one (no CoinGecko call). At most six
// quotes; nothing is sent. Notes go to .raw-capture/r23-notes.txt.
//   ./node_modules/vitest/vitest.mjs run --config vitest.live.config.mts r23
import { appendFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { createJupiterOrderClient } from '@client/jupiter-order';
import { createQuoteScheduler } from '@client/quote-scheduler';
import { quoteAllowsBurn } from '@core/gate';
import { planQuotes } from '@core/sellable';

import { callCounts, spend } from '../../scripts/lib/fixture-io.mjs';
import { pricedWallets } from '../support/recorded-wallets';

const note = (line: string) => appendFileSync(new URL('../../.raw-capture/r23-notes.txt', import.meta.url), `${line}\n`);
const EPCT = 'CvB1ztJvpYQPvdPBePtRzjL4aQidjydtUz61NWgcgQtP';
const clock = { now: () => Date.now() };
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

describe('R2.3 live: "Insufficient liquidity" lands as "not at once"', { timeout: 120_000 }, () => {
  it('EPCT: not an error, with the part Jupiter could take as evidence, and never burnable', async () => {
    const { wallets } = await pricedWallets();
    const epct = wallets.many.valued.find((h) => h.mint === EPCT)!;
    const jupiter = createJupiterOrderClient({
      io: {
        fetch: async (input, init) => {
          spend('jupiter:r23');
          const response = await fetch(input, init);
          if (response.status !== 200) note(`  Jupiter HTTP ${response.status}: ${(await response.clone().text()).replace(/"requestId":"[^"]*",?/, '').slice(0, 160)}`);
          return response;
        },
        clock,
        sleep,
        random: Math.random,
        log: () => undefined,
      },
    });
    const { results } = await createQuoteScheduler({ order: jupiter.order, clock, sleep }).run(planQuotes([epct]));
    const result = results.get(epct.mint)!;
    note(`EPCT listed $${epct.listedValueUsd?.toFixed(2)}, balance ${epct.raw}: ${JSON.stringify(result, (_, v) => (typeof v === 'bigint' ? String(v) : (v as unknown)))}`);
    note(`may count towards a burn: ${quoteAllowsBurn(result, epct.marketData)}; quotes used ${(callCounts() as Record<string, number>)['jupiter:r23']} of 6`);
    expect(result).toMatchObject({ kind: 'noQuote', scope: 'atFullSize' });
    expect(result.kind === 'noQuote' && result.part).toBeTruthy();
    expect(quoteAllowsBurn(result, epct.marketData)).toBe(false);
  });
});
