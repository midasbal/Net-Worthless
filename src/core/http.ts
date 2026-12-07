// The shared plumbing of the upstream clients, server and browser (roadmap R0.7): one HTTP attempt with a timeout, a response size cap, and the
// mapping of failures to typed errors. No error ever carries a URL, a body or a message copied from the network.
import type { UpstreamIo } from './io';
import { UpstreamError } from './upstream-error';

export interface RawResponse {
  readonly status: number;
  readonly headers: Headers;
  readonly text: string;
}

/** How long the upstream asked us to wait: `retry-after` (seconds), else `x-ratelimit-reset` (epoch seconds). */
export function retryAfterMs(headers: Headers, nowMs: number): number | undefined {
  const after = headers.get('retry-after');
  if (after !== null && /^\d{1,6}$/.test(after)) return parseInt(after, 10) * 1000;
  const reset = headers.get('x-ratelimit-reset');
  if (reset !== null && /^\d{9,11}$/.test(reset)) return Math.max(0, parseInt(reset, 10) * 1000 - nowMs);
  return undefined;
}

/** The body as text, read as a stream and counted in bytes: it stops at the first chunk past `maxBytes` and returns null. */
export async function readCapped(response: Response, maxBytes: number): Promise<string | null> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder();
  let text = '';
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > maxBytes) {
      // Not awaited: cancelling one branch of a teed body (a caching fetch) settles only when the other branch is cancelled too.
      void reader.cancel().catch(() => undefined);
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
}

/** One HTTP attempt. Throws `timeout` or `network` (fixed words) and never includes anything from the failure. */
export async function sendOnce(io: UpstreamIo, upstream: string, url: string, init: RequestInit, limits: { timeoutMs: number; maxBytes: number }): Promise<RawResponse> {
  let response: Response;
  try {
    response = await io.fetch(url, { ...init, signal: AbortSignal.timeout(limits.timeoutMs) });
  } catch (error) {
    // Only the error's name is read; its message, cause and stack (which can hold the URL, and so a key) are dropped here.
    const name = error instanceof Error ? error.name : '';
    if (name === 'ResponseTooLargeError') throw new UpstreamError(upstream, 'malformed_response');
    throw new UpstreamError(upstream, name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network', { counted: true });
  }
  let text: string | null;
  try {
    text = await readCapped(response, limits.maxBytes);
  } catch {
    throw new UpstreamError(upstream, 'network', { counted: true });
  }
  if (text === null) throw new UpstreamError(upstream, 'malformed_response', { status: response.status });
  return { status: response.status, headers: response.headers, text };
}

export function parseJson(upstream: string, text: string, status: number): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new UpstreamError(upstream, 'malformed_response', { status });
  }
}

/** True when this runtime gives a JSON reviver the literal text of a value (`context.source`: Node 21 and later, current browsers). */
export const JSON_SOURCE_ACCESS: boolean = (() => {
  let seen = false;
  try {
    JSON.parse('1', (_key, value, context?: { source?: string }) => {
      seen = context?.source === '1';
      return value;
    });
  } catch {
    seen = false;
  }
  return seen;
})();

/**
 * JSON.parse that keeps integers above 2^53 exact (roadmap R1.1, THREAT_MODEL GAP-13): an integer literal the double cannot hold
 * becomes a `bigint` from the literal text. Without source access (`sourceAccess: false`, or a runtime that lacks it) such a number
 * stays an inexact double, and the u64 readers treat it as unknown.
 */
export function parseJsonExact(upstream: string, text: string, status: number, options: { readonly sourceAccess?: boolean } = {}): unknown {
  const exact = options.sourceAccess ?? JSON_SOURCE_ACCESS;
  try {
    if (!exact) return JSON.parse(text) as unknown;
    return JSON.parse(text, (_key, value: unknown, context?: { source?: string }) => {
      if (typeof value === 'number' && !Number.isSafeInteger(value) && context?.source !== undefined && /^-?\d+$/.test(context.source)) return BigInt(context.source);
      return value;
    }) as unknown;
  } catch {
    throw new UpstreamError(upstream, 'malformed_response', { status });
  }
}
