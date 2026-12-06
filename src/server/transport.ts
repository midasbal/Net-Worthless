// A transport that is not Next.js's patched `fetch` (roadmap R0.7 follow-up, rule X3). The patched fetch records the URL of
// every request, query string included, in its trace spans (`http.url`), its fetch metrics and the dev log, and Vercel
// records a span for every outbound request by default. A Helius URL carries the key (A10) and a Jupiter build URL carries
// the wallet address, so those two clients are handed this function instead: it speaks HTTPS through `node:https`, which
// Next does not wrap. It keeps the same contract as `fetch` (a `Response`, `AbortSignal` honoured), enforces the response
// size cap while the body streams, and fails with fixed words: nothing of the URL, the error or the cause is copied.
import 'server-only';

import http from 'node:http';
import https from 'node:https';

import type { Fetch } from '@core/io';

export interface DirectFetchOptions {
  readonly maxBytes: number;
  /** Tests only: allow plain HTTP to a loopback address. */
  readonly allowInsecureLoopback?: boolean;
}

const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

const fixedError = (name: string, message: string): Error => Object.assign(new TypeError(message), { name });

export function createDirectFetch(options: DirectFetchOptions): Fetch {
  return (input, init) =>
    new Promise<Response>((resolve, reject) => {
      let url: URL;
      try {
        url = new URL(String(input));
      } catch {
        reject(fixedError('InvalidUrlError', 'invalid url'));
        return;
      }
      const loopback = options.allowInsecureLoopback === true && url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost');
      if (url.protocol !== 'https:' && !loopback) {
        reject(fixedError('InvalidUrlError', 'invalid url'));
        return;
      }
      const signal = init?.signal ?? undefined;
      if (signal?.aborted) {
        reject(abortReason(signal));
        return;
      }
      const headers: Record<string, string> = {};
      new Headers(init?.headers).forEach((value, key) => {
        headers[key] = value;
      });
      const body = typeof init?.body === 'string' ? init.body : undefined;
      if (body !== undefined) headers['content-length'] = String(Buffer.byteLength(body));

      const onAbort = () => request.destroy(abortReason(signal));
      let settled = false;
      const fail = (error: Error) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        reject(error);
      };
      const request = (loopback ? http : https).request(url, { method: init?.method ?? 'GET', headers }, (response) => {
        const chunks: Buffer[] = [];
        let size = 0;
        let tooLarge = false;
        response.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (tooLarge) return;
          if (size > options.maxBytes) {
            tooLarge = true;
            fail(fixedError('ResponseTooLargeError', 'response too large'));
            request.destroy();
            return;
          }
          chunks.push(chunk);
        });
        response.on('end', () => {
          if (tooLarge || settled) return;
          settled = true;
          signal?.removeEventListener('abort', onAbort);
          const status = response.statusCode ?? 0;
          const responseHeaders = new Headers();
          for (const [key, value] of Object.entries(response.headers)) {
            for (const v of Array.isArray(value) ? value : value === undefined ? [] : [value]) responseHeaders.append(key, v);
          }
          resolve(new Response(NULL_BODY_STATUSES.has(status) ? null : Buffer.concat(chunks), { status, headers: responseHeaders }));
        });
        response.on('error', () => fail(fixedError('NetworkError', 'fetch failed')));
        response.on('close', () => fail(fixedError('NetworkError', 'fetch failed'))); // closed before the end: a cut answer
      });
      // Whatever went wrong, nothing of it is passed on: not the message, not the cause, not the URL.
      request.on('error', (error: Error) => fail(error.name === 'TimeoutError' || error.name === 'AbortError' ? error : fixedError('NetworkError', 'fetch failed')));
      signal?.addEventListener('abort', onAbort, { once: true });
      request.end(body);
    });
}

function abortReason(signal: AbortSignal | undefined): Error {
  const reason: unknown = signal?.reason;
  const name = reason instanceof Error ? reason.name : 'AbortError';
  return fixedError(name === 'TimeoutError' ? 'TimeoutError' : 'AbortError', 'aborted');
}
