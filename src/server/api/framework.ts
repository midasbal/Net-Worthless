// The shared shape of every route (roadmap R0.8, planning/R08_DESIGN.md): one pipeline, in one order, for all of them.
//   method -> no query on a POST -> same-origin -> per-IP limit -> content type and size -> JSON -> zod -> run -> answer.
// Every answer is JSON; every error is `{ error: { code, message } }` with fixed words (nothing from an upstream, nothing
// from the request); `Cache-Control` is `no-store` except on the public GET reads that say otherwise; no cookies, ever.
// The log line is the route's name, the status and the time: no address, no IP, no body.
import 'server-only';

import { z } from 'zod';

import { API } from '@core/constants';
import type { Clock } from '@core/io';
import { UpstreamError } from '@core/upstream-error';

export type ApiErrorCode =
  | 'method_not_allowed'
  | 'rpc_method_not_allowed'
  | 'query_not_allowed'
  | 'cross_origin'
  | 'rate_limited'
  | 'unsupported_media_type'
  | 'payload_too_large'
  | 'bad_request'
  | 'not_found'
  | 'coingecko_unavailable'
  | 'upstream_unavailable'
  | 'upstream_timeout'
  | 'upstream_malformed'
  | 'upstream_rejected'
  | 'rpc_error'
  | 'rejected'
  | 'no_quote'
  | 'simulation_failed'
  | 'internal';

const STATUS: Record<ApiErrorCode, number> = {
  method_not_allowed: 405,
  rpc_method_not_allowed: 400,
  query_not_allowed: 400,
  cross_origin: 403,
  rate_limited: 429,
  unsupported_media_type: 415,
  payload_too_large: 413,
  bad_request: 400,
  not_found: 404,
  coingecko_unavailable: 503,
  upstream_unavailable: 502,
  upstream_timeout: 504,
  upstream_malformed: 502,
  upstream_rejected: 502,
  rpc_error: 502,
  rejected: 422,
  no_quote: 422,
  simulation_failed: 422,
  internal: 500,
};

const MESSAGE: Record<ApiErrorCode, string> = {
  method_not_allowed: 'This route does not accept that method.',
  rpc_method_not_allowed: 'That network method is not available here.',
  query_not_allowed: 'This route takes no query string.',
  cross_origin: 'Requests from other sites are not accepted.',
  rate_limited: 'Too many requests. Please slow down.',
  unsupported_media_type: 'The request must be JSON.',
  payload_too_large: 'The request is too large.',
  bad_request: 'The request is not valid.',
  not_found: 'Not found.',
  coingecko_unavailable: 'CoinGecko data is unavailable right now.',
  upstream_unavailable: 'A service we depend on is unavailable right now.',
  upstream_timeout: 'A service we depend on took too long.',
  upstream_malformed: 'A service we depend on sent an answer we cannot use.',
  upstream_rejected: 'A service we depend on refused the request.',
  rpc_error: 'The network refused the request.',
  rejected: 'This transaction is not one this app relays.',
  no_quote: 'There is no quote for this token.',
  simulation_failed: 'The simulation of this transaction failed.',
  internal: 'Something went wrong.',
};

/** A failure with a code and, optionally, fixed machine-readable details (never free text). */
export class ApiError extends Error {
  readonly code: ApiErrorCode;
  readonly details: Readonly<Record<string, string | number | readonly string[]>>;
  constructor(code: ApiErrorCode, details: Readonly<Record<string, string | number | readonly string[]>> = {}) {
    super(code);
    this.name = 'ApiError';
    this.code = code;
    this.details = details;
  }
}

/** What an upstream failure means to our caller. The upstream's own words never travel. */
export function apiErrorFrom(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  if (error instanceof UpstreamError) {
    switch (error.code) {
      case 'validation':
        return new ApiError('bad_request');
      case 'method_not_allowed':
        return new ApiError('rpc_method_not_allowed');
      case 'not_found':
        return new ApiError('not_found');
      case 'rate_limited':
        return new ApiError('rate_limited', error.retryAfterMs === undefined ? {} : { retryAfterMs: error.retryAfterMs });
      case 'breaker_open':
        return new ApiError('coingecko_unavailable');
      case 'timeout':
        return new ApiError('upstream_timeout');
      case 'unavailable':
      case 'network':
        return new ApiError('upstream_unavailable');
      case 'malformed_response':
        return new ApiError('upstream_malformed');
      case 'rpc_error':
        return new ApiError('rpc_error', error.rpcCode === undefined ? {} : { rpcCode: error.rpcCode });
      default:
        return new ApiError('upstream_rejected'); // unauthorized, forbidden, plan_restricted: our key's problem, not the caller's
    }
  }
  return new ApiError('internal');
}

export interface RouteLogLine {
  readonly route: string;
  readonly status: number;
  readonly ms: number;
  readonly code?: string;
  /** An unexpected failure: its class name, never its message or stack. */
  readonly errorClass?: string;
}

const SECURITY_RESPONSE_HEADERS = { 'x-content-type-options': 'nosniff', 'cross-origin-resource-policy': 'same-origin' } as const;

/** Raw units are bigints inside the app; on the wire they are decimal strings (never a JSON number). */
const bigintAsString = (_key: string, value: unknown): unknown => (typeof value === 'bigint' ? value.toString() : value);

export function jsonResponse(status: number, body: unknown, cacheControl: string, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body, bigintAsString), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': cacheControl, ...SECURITY_RESPONSE_HEADERS, ...extra } });
}

export function errorResponse(error: ApiError): Response {
  const retryAfterMs = error.details['retryAfterMs'];
  const extra: Record<string, string> = {};
  if (error.code === 'method_not_allowed') extra['allow'] = String(error.details['allow'] ?? 'POST');
  if (typeof retryAfterMs === 'number') extra['retry-after'] = String(Math.max(1, Math.ceil(retryAfterMs / 1000)));
  if (error.code === 'rate_limited' && extra['retry-after'] === undefined) extra['retry-after'] = '5';
  const details = Object.fromEntries(Object.entries(error.details).filter(([key]) => key !== 'allow'));
  return jsonResponse(STATUS[error.code], { error: { code: error.code, message: MESSAGE[error.code], ...details } }, 'no-store', extra);
}

// ---- per-IP limit (per instance) ------------------------------------------------------------------------------------

export type LimitGroup = keyof typeof API.perMinute;

/** One token bucket per (group, client). Memory only; at most `limiterMaxKeys` entries, oldest evicted. Never logged. */
export function createLimiter(clock: Clock) {
  const buckets = new Map<string, { tokens: number; at: number }>();
  return {
    /** Null when the request may go; otherwise the milliseconds until a token is back. */
    take(group: LimitGroup, client: string): number | null {
      const perMinute = API.perMinute[group];
      const key = `${group}|${client}`;
      const now = clock.now();
      const bucket = buckets.get(key) ?? { tokens: perMinute, at: now };
      bucket.tokens = Math.min(perMinute, bucket.tokens + ((now - bucket.at) / 60_000) * perMinute);
      bucket.at = now;
      buckets.delete(key); // re-inserted last: Map keeps insertion order, so the first key is the oldest
      if (bucket.tokens < 1) {
        buckets.set(key, bucket);
        return Math.ceil(((1 - bucket.tokens) / perMinute) * 60_000);
      }
      bucket.tokens -= 1;
      buckets.set(key, bucket);
      while (buckets.size > API.limiterMaxKeys) {
        const oldest = buckets.keys().next().value;
        if (oldest === undefined) break;
        buckets.delete(oldest);
      }
      return null;
    },
    size: () => buckets.size,
  };
}
export type Limiter = ReturnType<typeof createLimiter>;

/**
 * The bucket of a client address: an IPv4 address is its own bucket; an IPv6 address is its /64 prefix (one subscriber holds a
 * whole /64, so a per-address bucket would be free to dodge); an IPv4-mapped IPv6 address (`::ffff:a.b.c.d`) is the IPv4 address.
 * Anything unreadable shares one bucket.
 */
export function bucketOf(text: string): string {
  let address = text.trim().toLowerCase();
  if (address.startsWith('[') && address.endsWith(']')) address = address.slice(1, -1);
  address = address.replace(/%[0-9a-z._~-]*$/, ''); // a zone id
  if (!address.includes(':')) return ipv4(address) ?? 'unknown';
  let tail: number[] = [];
  const dotted = /^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/.exec(address); // an embedded IPv4 tail (::ffff:192.0.2.1)
  if (dotted) {
    const octets = (ipv4(dotted[2] ?? '') ?? '').replace('v4:', '').split('.').map(Number);
    if (octets.length !== 4) return 'unknown';
    tail = [((octets[0] ?? 0) << 8) | (octets[1] ?? 0), ((octets[2] ?? 0) << 8) | (octets[3] ?? 0)];
    address = `${dotted[1] ?? ''}0:0`;
  }
  const halves = address.split('::');
  if (halves.length > 2) return 'unknown';
  const parse = (part: string): number[] | undefined => {
    if (part === '') return [];
    const groups = part.split(':');
    return groups.every((g) => /^[0-9a-f]{1,4}$/.test(g)) ? groups.map((g) => parseInt(g, 16)) : undefined;
  };
  const left = parse(halves[0] ?? '');
  const right = parse(halves[1] ?? '');
  if (left === undefined || right === undefined) return 'unknown';
  let groups: number[];
  if (halves.length === 2) {
    const zeros = 8 - left.length - right.length;
    if (zeros < 1) return 'unknown';
    groups = [...left, ...new Array<number>(zeros).fill(0), ...right];
  } else {
    groups = left;
  }
  if (groups.length !== 8) return 'unknown';
  if (tail.length === 2) groups = [...groups.slice(0, 6), ...tail];
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) return `v4:${(groups[6] ?? 0) >> 8}.${(groups[6] ?? 0) & 255}.${(groups[7] ?? 0) >> 8}.${(groups[7] ?? 0) & 255}`;
  return `v6:${groups.slice(0, 4).map((g) => g.toString(16)).join(':')}`;
}

function ipv4(text: string): string | undefined {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (!match) return undefined;
  const parts = match.slice(1).map(Number);
  return parts.every((n) => n <= 255) ? `v4:${parts.join('.')}` : undefined;
}

/** The first address of `x-forwarded-for` (Vercel overwrites the header and does not forward external values). */
export function clientKey(headers: Headers): string {
  return bucketOf((headers.get('x-forwarded-for') ?? headers.get('x-real-ip') ?? '').split(',')[0] ?? '');
}

// ---- same-origin ----------------------------------------------------------------------------------------------------

/**
 * `Sec-Fetch-Site` when the browser sends it, else `Origin` against our own host, else (a client that is not a browser) nothing
 * to check. Never `Referer`: `Referrer-Policy: no-referrer` removes it (TM GAP-1). This stops other websites from using our API
 * through a visitor's browser; it does not stop `curl`, scripts or servers, which send whatever headers they like.
 */
export function crossOrigin(request: Request): boolean {
  const site = request.headers.get('sec-fetch-site');
  if (site !== null) return site !== 'same-origin';
  const origin = request.headers.get('origin');
  if (origin === null) return false;
  try {
    return new URL(origin).host !== new URL(request.url).host;
  } catch {
    return true;
  }
}

// ---- the body -------------------------------------------------------------------------------------------------------

/** Reads at most `cap` bytes of JSON; the declared length is checked first and the stream again while it is read. */
export async function readJson(request: Request, cap: number): Promise<unknown> {
  const type = request.headers.get('content-type') ?? '';
  if (!/^application\/json(\s*;|$)/i.test(type)) throw new ApiError('unsupported_media_type');
  const declared = request.headers.get('content-length');
  if (declared !== null && /^\d+$/.test(declared) && parseInt(declared, 10) > cap) throw new ApiError('payload_too_large');
  const reader = request.body?.getReader();
  if (!reader) throw new ApiError('bad_request');
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > cap) {
      await reader.cancel();
      throw new ApiError('payload_too_large');
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new ApiError('bad_request');
  }
}

// ---- the route ------------------------------------------------------------------------------------------------------

export interface RouteDeps {
  readonly clock: Clock;
  readonly limiter: Limiter;
  readonly log: (line: RouteLogLine) => void;
}

export interface RouteSpec<Input> {
  readonly name: string;
  readonly method: 'GET' | 'POST';
  readonly group: LimitGroup;
  /** Same-origin is checked on every route but the health route. */
  readonly checkOrigin: boolean;
  readonly bodyCap?: number;
  /** For a GET: the query parameters it takes (and nothing else). */
  readonly queryParams?: readonly string[];
  readonly input: z.ZodType<Input>;
  /** `Cache-Control` of a success (a function of the result, so an answer that is only partly readable is never cached). */
  readonly cache: string | ((result: unknown) => string);
  readonly run: (input: Input) => Promise<unknown>;
}

/** The class name of anything thrown, and nothing else: a message or a stack can hold an address or a key. */
function className(error: unknown): string {
  const name = error instanceof Error ? error.constructor.name : typeof error;
  return /^[A-Za-z0-9_$]{1,64}$/.test(name) ? name : 'Error';
}

export function createRoute<Input>(deps: RouteDeps, spec: RouteSpec<Input>): (request: Request) => Promise<Response> {
  return async (request) => {
    const started = deps.clock.now();
    let response: Response;
    let code: string | undefined;
    let errorClass: string | undefined;
    try {
      if (request.method !== spec.method) throw new ApiError('method_not_allowed', { allow: spec.method });
      const url = new URL(request.url);
      if (spec.method === 'POST' && url.search !== '') throw new ApiError('query_not_allowed');
      if (spec.checkOrigin && crossOrigin(request)) throw new ApiError('cross_origin');
      const wait = deps.limiter.take(spec.group, clientKey(request.headers));
      if (wait !== null) throw new ApiError('rate_limited', { retryAfterMs: wait });
      let raw: unknown;
      if (spec.method === 'POST') {
        raw = await readJson(request, spec.bodyCap ?? API.bodyCapBytes.coingecko);
      } else {
        const allowed = spec.queryParams ?? [];
        const names = [...url.searchParams.keys()];
        if (names.some((n) => !allowed.includes(n)) || new Set(names).size !== names.length) throw new ApiError('bad_request');
        raw = Object.fromEntries(url.searchParams);
      }
      const parsed = spec.input.safeParse(raw);
      if (!parsed.success) throw new ApiError('bad_request');
      const result = await spec.run(parsed.data);
      response = jsonResponse(200, { result }, typeof spec.cache === 'function' ? spec.cache(result) : spec.cache);
    } catch (error) {
      const failure = apiErrorFrom(error);
      code = failure.code;
      if (!(error instanceof ApiError) && !(error instanceof UpstreamError)) errorClass = className(error);
      response = errorResponse(failure);
    }
    deps.log({ route: spec.name, status: response.status, ms: deps.clock.now() - started, ...(code === undefined ? {} : { code }), ...(errorClass === undefined ? {} : { errorClass }) });
    return response;
  };
}
