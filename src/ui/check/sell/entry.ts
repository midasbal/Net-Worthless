// Selling one token, one module: the sale flow and its sheet, over the page's one executor. Loaded on first use.
import type { CloseFlow } from '@client/close-flow';
import { createSaleFlow, type SaleFlow } from '@client/sale-flow';
import type { WalletSession } from '@client/wallet/session';
import { yieldToBrowser } from '@client/yield-to-browser';
import type { CoinGeckoState } from '@core/fallback';

export { SaleSheet, type SaleTarget } from './SaleSheet';

let made: SaleFlow | null = null;
let screen: () => CoinGeckoState = () => ({ unavailable: false, keyEnded: false });

/** One for the page, so that a sale is still there when its sheet is opened again. */
export function startSaleFlow(session: WalletSession, flow: CloseFlow, coingecko: () => CoinGeckoState): SaleFlow {
  screen = coingecko;
  made ??= createSaleFlow({
    fetch: (input, init) => fetch(input, init),
    clock: { now: () => Date.now() },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    random: Math.random,
    pause: yieldToBrowser,
    timer: (act, ms) => {
      const id = setTimeout(act, ms);
      return () => clearTimeout(id);
    },
    session,
    flow,
    coingecko: () => screen(),
  });
  return made;
}
