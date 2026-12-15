// Burning, one module: the burn flow and its sheet, over the page's one executor. Loaded on first use.
import { createBurnFlow, type BurnFlow } from '@client/burn-flow';
import type { CloseFlow } from '@client/close-flow';
import type { WalletSession } from '@client/wallet/session';
import { yieldToBrowser } from '@client/yield-to-browser';
import type { CoinGeckoState } from '@core/fallback';

export { BurnSheet } from './BurnSheet';

let made: BurnFlow | null = null;
let screen: () => CoinGeckoState = () => ({ unavailable: false, keyEnded: false });

/** One for the page, so that a run is still there when its sheet is opened again. */
export function startBurnFlow(session: WalletSession, flow: CloseFlow, coingecko: () => CoinGeckoState): BurnFlow {
  screen = coingecko;
  made ??= createBurnFlow({
    fetch: (input, init) => fetch(input, init),
    clock: { now: () => Date.now() },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    random: Math.random,
    pause: yieldToBrowser,
    session,
    flow,
    coingecko: () => screen(),
  });
  return made;
}
