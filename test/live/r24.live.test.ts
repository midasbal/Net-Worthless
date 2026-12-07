// R2.4 live (test:live), carry-overs b and c. Nothing is sent.
//   b: does a plain "Failed to get quotes" at full size ever quote at a smaller size? Holdings of 4mAeCB (its recorded reading):
//      the thin-pool tokens research could not sell first (a smaller size would most plausibly route there), then unlisted ones.
//      Keyless Jupiter through the product's client, at most 30 quotes.
//   c: how long CoinGecko pricing takes, through our route and client (tidy and 4mAeCB; at most 6 calls; recorded mints, no Helius).
// Needs COINGECKO_API_KEY (read by name, for c). Notes go to .raw-capture/r24-notes.txt.
//   node --env-file=/root/long-tail/.env ./node_modules/vitest/vitest.mjs run --config vitest.live.config.mts r24
import { appendFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { createEnrichment } from '@client/enrichment';
import { createJupiterOrderClient } from '@client/jupiter-order';
import { holdingsOf } from '@core/market';
import { baseUnits } from '@core/money';
import { createLimiter } from '@server/api/framework';
import { createApiRoutes } from '@server/api/routes';
import { createCoinGeckoClient } from '@server/clients/coingecko';
import { createHeliusClient } from '@server/clients/helius';
import { createJupiterBuildClient } from '@server/clients/jupiter-build';
import { createHealthBoard } from '@server/health';
import { createServerIo } from '@server/io';

import { callCounts, spend } from '../../scripts/lib/fixture-io.mjs';
import { readRecorded } from '../support/reader';

const note = (line: string) => appendFileSync(new URL('../../.raw-capture/r24-notes.txt', import.meta.url), `${line}\n`);
const used = (name: string) => (callCounts() as Record<string, number>)[name] ?? 0;
const clock = { now: () => Date.now() };
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

// Symbol or "unlisted", then the first characters of the mint.
const CANDIDATES: readonly (readonly [string, string])[] = [
  ['RTX', 'J1wnHd'], ['GOFX', 'GFX1Zj'], ['xWHALES', '3wCoTb'], ['UST', '9vMJfx'], ['sSTREAM', '8oNKiU'], ['LDT', 'LDTqtA'], ['VALOR', 'VRTvcv'], ['SOBB', 'KDrieg'],
  ['unlisted', 'HkYhgs'], ['unlisted', 'SH1PDp'], ['unlisted', 'AZHXFR'], ['unlisted', 'FbRm3b'], ['unlisted', 'CBdvRh'], ['unlisted', 'E5x69n'], ['unlisted', '3AkCKf'], ['unlisted', 'DLaUxu'],
];

describe('R2.4 live b: plain refusals at smaller sizes', { timeout: 280_000 }, () => {
  it('asks 10 % and 1 % of what was refused outright at full size', async () => {
    const holdings = holdingsOf((await readRecorded('many')).reading.accounts);
    const jupiter = createJupiterOrderClient({
      io: {
        fetch: async (input, init) => {
          spend('jupiter:r24');
          const started = Date.now();
          const response = await fetch(input, init);
          note(`    HTTP ${response.status} in ${Date.now() - started} ms; ratelimit remaining ${response.headers.get('x-ratelimit-remaining')} current ${response.headers.get('x-ratelimit-current')} reset ${response.headers.get('x-ratelimit-reset')} now ${Math.floor(Date.now() / 1000)}`);
          return response;
        },
        clock,
        sleep,
        random: Math.random,
        log: () => undefined,
      },
    });
    const ask = async (mint: string, amount: bigint) => {
      const answer = await jupiter.order({ inputMint: mint as never, outputMint: 'So11111111111111111111111111111111111111112' as never, amount: baseUnits(amount) });
      return answer.kind === 'ok' ? `quote ${answer.outAmount} lamports` : answer.tooMuch ? 'insufficient liquidity' : 'plain refusal';
    };
    let plain = 0;
    let quotedSmaller = 0;
    for (const [label, prefix] of CANDIDATES) {
      // Three quotes are needed for one more measurement.
      if (plain >= 10 || used('jupiter:r24') > 27) break;
      const held = holdings.find((h) => h.mint.startsWith(prefix));
      if (!held) continue;
      try {
        const full = await ask(held.mint, held.raw);
        note(`${label} ${held.mint} amount ${held.raw}: full ${full}`);
        if (full !== 'plain refusal') continue;
        plain += 1;
        for (const share of [10n, 100n]) {
          const answer = await ask(held.mint, held.raw / share);
          note(`  1/${share} (${held.raw / share}): ${answer}`);
          if (answer !== 'plain refusal') quotedSmaller += 1;
        }
      } catch (error) {
        note(`  ${label} ${held.mint}: error ${(error as { code?: string }).code ?? (error as Error).name}`);
      }
    }
    note(`plain refusals measured ${plain}; smaller sizes that answered anything else ${quotedSmaller}; quotes used ${used('jupiter:r24')} of 30`);
    expect(plain).toBeGreaterThan(0);
  });
});

describe('R2.4 live c: CoinGecko pricing time', { timeout: 100_000 }, () => {
  it('times the product enrichment on recorded mints, cold cache', async () => {
    const io = createServerIo('direct', () => undefined);
    const latencies: number[] = [];
    const routes = createApiRoutes({
      clock,
      limiter: createLimiter(clock),
      log: () => undefined,
      helius: createHeliusClient({ apiKey: 'not-used-in-r24', io }),
      coingecko: createCoinGeckoClient({
        apiKey: process.env['COINGECKO_API_KEY'] ?? '',
        io: {
          ...io,
          fetch: async (input: string | URL, init?: RequestInit) => {
            spend('coingecko:r24');
            const started = performance.now();
            const response = await io.fetch(input, init);
            await response.clone().arrayBuffer();
            latencies.push(Math.round(performance.now() - started));
            return response;
          },
        },
      }),
      jupiterBuild: createJupiterBuildClient({ apiKey: 'not-used-in-r24', io: createServerIo('framework', () => undefined) }),
      board: createHealthBoard(),
    });
    for (const id of ['tidy', 'many'] as const) {
      const mints = holdingsOf((await readRecorded(id)).reading.accounts).map((h) => h.mint);
      const enrichment = createEnrichment({
        fetch: (input, init) => routes.tokens(new Request(`https://app.test${String(input)}`, { ...init, headers: { 'content-type': 'application/json' } })),
        clock,
        sleep,
        random: Math.random,
      });
      const from = latencies.length;
      const started = performance.now();
      let first = 0;
      const { readings, unavailable } = await enrichment.read(mints, () => (first ||= performance.now() - started));
      const total = performance.now() - started;
      note(`${id}: ${mints.length} mints, ${latencies.length - from} calls, first prices ${Math.round(first)} ms, all ${Math.round(total)} ms; call latencies ${latencies.slice(from).join(', ')} ms; unchecked ${[...readings.values()].filter((r) => r.marketData === 'unchecked').length}`);
      expect(unavailable).toBe(false);
    }
    note(`CoinGecko calls ${used('coingecko:r24')} of 6`);
  });
});
