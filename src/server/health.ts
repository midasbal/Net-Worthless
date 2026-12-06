// Health (roadmap R0.8): what THIS instance has seen of each upstream, never a call to one. A health route that called the
// upstreams would be an amplifier and a probe for anyone who can reach it. Three failures in the last five outcomes is
// "degraded"; so is CoinGecko while its breaker is open; no data yet is "up".
import 'server-only';

import type { LogLine } from '@core/io';

export type Health = 'up' | 'degraded';
export interface HealthReport {
  readonly coingecko: Health;
  readonly helius: Health;
  readonly jupiter: Health;
}

const NAMES = { coingecko: 'coingecko', helius: 'helius', 'jupiter-build': 'jupiter' } as const;
const WINDOW = 5;
const FAILURES = 3;

export function createHealthBoard() {
  const recent: Record<keyof HealthReport, boolean[]> = { coingecko: [], helius: [], jupiter: [] };
  let breakerOpen = false;
  const push = (name: keyof HealthReport, ok: boolean) => {
    const list = recent[name];
    list.push(ok);
    if (list.length > WINDOW) list.shift();
  };
  return {
    /** Fed by the log sink every upstream client already writes to. */
    record(line: LogLine): void {
      const name = (NAMES as Record<string, keyof HealthReport | undefined>)[line.upstream];
      if (name === undefined) return;
      if (line.event === 'breaker_open') breakerOpen = true;
      else if (line.event === 'breaker_closed') breakerOpen = false;
      else if (line.event === 'attempt' && line.status !== undefined) push(name, line.status < 500 && line.status !== 401 && line.status !== 403);
      else if (line.event === 'retry' && (line.code === 'timeout' || line.code === 'network' || line.code === 'unavailable')) push(name, false);
    },
    report(): HealthReport {
      const state = (name: keyof HealthReport): Health => (recent[name].filter((ok) => !ok).length >= FAILURES ? 'degraded' : 'up');
      return { coingecko: breakerOpen ? 'degraded' : state('coingecko'), helius: state('helius'), jupiter: state('jupiter') };
    },
  };
}
export type HealthBoard = ReturnType<typeof createHealthBoard>;
