// What may pass on its own is asked again (SPEC 9 (9)). Apart from the gate that also uses it, so that reading a wallet does not
// bring the planner and the verifier with it.
import { UPSTREAM } from '@core/constants';
import { backoffMs } from '@core/flow';
import type { Random, Sleep } from '@core/io';

import { ReadError, type RpcCall } from './account-reader';

const TRANSIENT_API: ReadonlySet<string> = new Set(['rate_limited', 'upstream_unavailable', 'upstream_timeout']);
/** JSON-RPC codes for a node that is behind: unhealthy, and "minimum context slot not reached". */
const NODE_BEHIND: ReadonlySet<number> = new Set([-32005, -32016]);
export const isTransient = (e: ReadError): boolean => e.code === 'network' || (e.code === 'api_error' && (TRANSIENT_API.has(e.apiCode ?? '') || (e.apiCode === 'rpc_error' && NODE_BEHIND.has(e.rpcCode ?? 0))));

/** Retries what may pass on its own, honouring `retry-after`; everything else is thrown at once. */
export function withRetries(rpc: RpcCall, io: { readonly sleep: Sleep; readonly random: Random }): RpcCall {
  const { maxAttempts, baseMs, capMs } = UPSTREAM.helius;
  return async (body) => {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await rpc(body);
      } catch (error) {
        if (!(error instanceof ReadError) || !isTransient(error) || attempt >= maxAttempts) throw error;
        await io.sleep(error.retryAfterMs === undefined ? backoffMs({ attempt, baseMs, capMs, jitter: UPSTREAM.jitter, random: io.random }) : Math.min(error.retryAfterMs, capMs));
      }
    }
  };
}
