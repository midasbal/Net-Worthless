// The I/O the server clients are built with (roadmap R0.7 follow-up). Two transports, chosen per upstream:
//  - `direct`: not Next's patched fetch (see transport.ts): for Helius (the key is in the URL) and Jupiter build (the wallet
//    address is in the URL);
//  - `framework`: the global fetch: for CoinGecko, whose URLs hold only public mints and whose key travels in a header.
// The log sink prints the fixed vocabulary of a `LogLine` as one JSON line: no address, URL, key or response text can be in it.
import 'server-only';

import type { Log, UpstreamIo } from '@core/io';

import { createDirectFetch } from './transport';

const MAX_BYTES = { direct: 8_000_000, framework: 8_000_000 } as const;

export const consoleLog: Log = (line) => {
  console.log(JSON.stringify(line));
};

export function createServerIo(transport: 'direct' | 'framework', log: Log = consoleLog): UpstreamIo {
  return {
    fetch: transport === 'direct' ? createDirectFetch({ maxBytes: MAX_BYTES.direct }) : (input, init) => fetch(input, { cache: 'no-store', ...init }),
    clock: { now: () => Date.now() },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    random: Math.random,
    log,
  };
}
