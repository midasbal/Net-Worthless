// Typed upstream errors (rule X6): every failure a client can report has a stable code, and a transient failure is never
// turned into a verdict such as "no quote". Messages are fixed words: they never carry a URL, an address or a key (X3).
export type UpstreamErrorCode =
  | 'unauthorized' // HTTP 401 that is not a plan restriction or a validation message
  | 'forbidden' // HTTP 403
  | 'plan_restricted' // HTTP 401 with error_code 10005
  | 'validation' // HTTP 400, an invalid input caught before the network, or a 401 that carries a validation message
  | 'not_found' // HTTP 404
  | 'rate_limited' // HTTP 429, after the bounded retries
  | 'unavailable' // HTTP 5xx
  | 'timeout'
  | 'network'
  | 'malformed_response' // the body is not what the schema says
  | 'breaker_open' // CoinGecko is marked unavailable (`coingecko_unavailable`)
  | 'method_not_allowed' // a Helius method outside the allowlist
  | 'rpc_error'; // a JSON-RPC error object in the answer

export class UpstreamError extends Error {
  readonly upstream: string;
  readonly code: UpstreamErrorCode;
  readonly status: number | undefined;
  /** How long the upstream asked us to wait, when it said. */
  readonly retryAfterMs: number | undefined;
  /** The JSON-RPC error code, for `rpc_error`. */
  readonly rpcCode: number | undefined;
  /** CoinGecko only: this failure counts toward the circuit breaker (SPEC 11). */
  readonly counted: boolean;
  /** CoinGecko only, with `breaker_open`: the pause is the hackathon key's end. */
  readonly keyEnded: boolean;

  constructor(upstream: string, code: UpstreamErrorCode, details: { status?: number; retryAfterMs?: number; rpcCode?: number; counted?: boolean; keyEnded?: boolean } = {}) {
    super(`${upstream}: ${code}`);
    this.name = 'UpstreamError';
    this.upstream = upstream;
    this.code = code;
    this.status = details.status;
    this.retryAfterMs = details.retryAfterMs;
    this.rpcCode = details.rpcCode;
    this.counted = details.counted ?? false;
    this.keyEnded = details.keyEnded ?? false;
  }

  /** True when trying again later may work (network, timeout, 429, 5xx). */
  get transient(): boolean {
    return this.code === 'rate_limited' || this.code === 'unavailable' || this.code === 'timeout' || this.code === 'network';
  }
}

export const isUpstreamError = (error: unknown): error is UpstreamError => error instanceof UpstreamError;
