// The production wiring of the routes: the clients, their transports and the in-process state, built once per server instance.
// Helius (the key is in the URL) and Jupiter build (the wallet address is in the URL) use the direct transport, outside
// Next's patched fetch; CoinGecko (a header key, public mints) uses the framework fetch (R0.7 follow-up, ROADMAP R0.8).
// `wireApi` is the one place this is written; its result type says the listings index is there, and a test builds it.
import 'server-only';

import type { Clock, Log, UpstreamIo } from '@core/io';

import { createCoinGeckoClient } from '../clients/coingecko';
import { createHeliusClient } from '../clients/helius';
import { createJupiterBuildClient } from '../clients/jupiter-build';
import { createCoinIndex } from '../coin-index';
import { serverEnv, type ServerEnv } from '../env';
import { createHealthBoard } from '../health';
import { consoleLog, createServerIo } from '../io';
import { createLimiter } from './framework';
import { createApiRoutes, type ApiDeps, type ApiRoutes } from './routes';

/** What the routes are built from in production: the listings index is required here, so the wiring cannot forget it. */
export type WiredDeps = ApiDeps & { readonly listings: NonNullable<ApiDeps['listings']> };

export function wireApi(env: ServerEnv, ioFor: (transport: 'direct' | 'framework', log: Log) => UpstreamIo, clock: Clock, sink: Log = consoleLog): WiredDeps {
  const board = createHealthBoard();
  const log: Log = (line) => {
    board.record(line);
    sink(line);
  };
  const coingecko = createCoinGeckoClient({ apiKey: env.coingeckoApiKey, io: ioFor('framework', log), forceUnavailable: env.coingeckoForceUnavailable });
  return {
    clock,
    limiter: createLimiter(clock),
    log: (line) => console.log(JSON.stringify(line)),
    helius: createHeliusClient({ apiKey: env.heliusApiKey, io: ioFor('direct', log) }),
    coingecko,
    listings: createCoinIndex({ load: () => coingecko.solanaCoins(), clock }),
    jupiterBuild: createJupiterBuildClient({ apiKey: env.jupiterApiKey, io: ioFor('direct', log) }),
    board,
  };
}

let cached: ApiRoutes | undefined;
export const serverRoutes = (): ApiRoutes => (cached ??= createApiRoutes(wireApi(serverEnv(), createServerIo, { now: () => Date.now() })));
