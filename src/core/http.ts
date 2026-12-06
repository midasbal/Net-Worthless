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
  let text: string;
  try {
    text = await response.text();
  } catch {
    throw new UpstreamError(upstream, 'network', { counted: true });
  }
  if (text.length > limits.maxBytes) throw new UpstreamError(upstream, 'malformed_response', { status: response.status });
  return { status: response.status, headers: response.headers, text };
}

export function parseJson(upstream: string, text: string, status: number): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new UpstreamError(upstream, 'malformed_response', { status });
  }
}
