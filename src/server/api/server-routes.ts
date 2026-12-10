// The production wiring of the routes: the clients, their transports and the in-process state, built once per server instance.
// Helius (the key is in the URL) and Jupiter build (the wallet address is in the URL) use the direct transport, outside
// Next's patched fetch; CoinGecko (a header key, public mints) uses the framework fetch (R0.7 follow-up, ROADMAP R0.8).
import 'server-only';

import { createCoinGeckoClient } from '../clients/coingecko';
import { createCoinIndex } from '../coin-index';
import { createHeliusClient } from '../clients/helius';
import { createJupiterBuildClient } from '../clients/jupiter-build';
import { serverEnv } from '../env';
import { createHealthBoard } from '../health';
import { consoleLog, createServerIo } from '../io';
import { createApiRoutes, type ApiRoutes } from './routes';
import { createLimiter } from './framework';

function createProductionRoutes(): ApiRoutes {
  const env = serverEnv();
  const board = createHealthBoard();
  const log = (line: Parameters<typeof consoleLog>[0]) => {
    board.record(line);
    consoleLog(line);
  };
  const clock = { now: () => Date.now() };
  const coingecko = createCoinGeckoClient({ apiKey: env.coingeckoApiKey, io: createServerIo('framework', log), forceUnavailable: env.coingeckoForceUnavailable });
  return createApiRoutes({
    clock,
    limiter: createLimiter(clock),
    log: (line) => console.log(JSON.stringify(line)),
    helius: createHeliusClient({ apiKey: env.heliusApiKey, io: createServerIo('direct', log) }),
    coingecko,
    listings: createCoinIndex({ load: () => coingecko.solanaCoins(), clock }),
    jupiterBuild: createJupiterBuildClient({ apiKey: env.jupiterApiKey, io: createServerIo('direct', log) }),
    board,
  });
}

let cached: ApiRoutes | undefined;
export const serverRoutes = (): ApiRoutes => (cached ??= createProductionRoutes());
