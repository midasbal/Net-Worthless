// R5.3: Jupiter's price endpoint, browser, keyless, used only while CoinGecko is unavailable. Public mints only, no wallet address.
// Measured 2026-12-08: it answers for the first 50 ids and silently ignores the rest, so 50 are asked at a time; a token it does not
// price is simply absent; its rate window is separate from the quotes', so it is paced on its own.
import * as z from 'zod/mini';

import { isMint } from '@core/address';
import { UPSTREAM } from '@core/constants';
import type { JupiterPrices } from '@core/fallback';
import { createWindowPacer, type WindowPacerConfig } from '@core/flow';
import { parseJson, sendOnce } from '@core/http';
import type { UpstreamIo } from '@core/io';
import { fromJsonDouble, type Decimal } from '@core/money';
import { UpstreamError } from '@core/upstream-error';

const NAME = 'jupiter-price';
const answer = z.record(z.string(), z.unknown());
const entry = z.object({ usdPrice: z.number() });

export function createJupiterPriceClient(options: { readonly io: UpstreamIo; readonly origin?: string; readonly pacing?: WindowPacerConfig; readonly maxWaitMs?: number }) {
  const { io } = options;
  const origin = options.origin ?? UPSTREAM.jupiter.origin;
  const pacer = createWindowPacer(io, options.pacing ?? UPSTREAM.jupiter.orderPacing);
  const size = UPSTREAM.jupiter.priceIdsPerRequest;

  /** One batch; null when there was no usable answer. */
  async function batch(mints: readonly string[]): Promise<Record<string, unknown> | null> {
    try {
      const paced = await pacer.run(io.clock.now() + (options.maxWaitMs ?? UPSTREAM.jupiter.orderMaxWaitMs), () =>
        sendOnce(io, NAME, `${origin}/price/v3?ids=${mints.join(',')}`, { method: 'GET', headers: { accept: 'application/json' } }, { timeoutMs: UPSTREAM.jupiter.timeoutMs, maxBytes: 1_000_000 }),
      );
      if (!paced.ok) return null;
      io.log({ upstream: NAME, event: 'attempt', status: paced.value.status });
      if (paced.value.status !== 200) return null;
      const parsed = z.safeParse(answer, parseJson(NAME, paced.value.text, 200));
      return parsed.success ? parsed.data : null;
    } catch (error) {
      if (!(error instanceof UpstreamError)) throw error;
      return null;
    }
  }

  async function prices(mints: readonly string[]): Promise<JupiterPrices> {
    const wanted = [...new Set(mints)].filter((m) => isMint(m));
    const usd = new Map<string, Decimal>();
    const unanswered = new Set<string>();
    for (let at = 0; at < wanted.length; at += size) {
      const asked = wanted.slice(at, at + size);
      const found = await batch(asked);
      for (const mint of asked) {
        if (!found) {
          unanswered.add(mint);
          continue;
        }
        const one = z.safeParse(entry, found[mint]);
        // A price that is not a positive number is no price.
        if (one.success && Number.isFinite(one.data.usdPrice) && one.data.usdPrice > 0) usd.set(mint, fromJsonDouble(one.data.usdPrice).value);
      }
    }
    return { usd, unanswered };
  }

  return { prices };
}
