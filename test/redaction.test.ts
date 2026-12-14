// Key redaction, proven (R0.7 follow-up, rule X3): whatever a failed transport throws, nothing of it survives in what a
// client throws or logs. The injected transport throws errors that carry the full keyed Helius URL in their message, their
// cause chain, their stack and their properties; the assertions then search every place an error can be read from.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { inspect } from 'node:util';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createJupiterOrderClient } from '@client/jupiter-order';
import { createPublicNodeClient } from '@client/publicnode';
import { createCoinGeckoClient } from '@server/clients/coingecko';
import { createHeliusClient } from '@server/clients/helius';
import { createJupiterBuildClient } from '@server/clients/jupiter-build';
import { createDirectFetch } from '@server/transport';

import { testIo, type Step } from './support/upstream';
import { HELIUS_ORIGIN } from '@server/upstream-origins';

const KEY = 'test-helius-key-9f3a7c1e5b2d4a60';
const WALLET = '4mAeCBbUuRotXviibCCUQb6suij7fWoVv7sZvwvyG5XW';
const MINT = 'xorcaYqbXUNz3474ubUMJAdu2xgPsew3rUCe5ughT3N';
const WSOL = 'So11111111111111111111111111111111111111112';
const KEYED_URL = `${HELIUS_ORIGIN}/?api-key=${KEY}`;

/** An error that holds the secret in its message, its stack, its own properties and a three-deep cause chain. */
function leaky(make: (message: string) => Error, secret = KEYED_URL): Error {
  const root = new Error(`connect ECONNREFUSED ${secret}`);
  const middle = new Error(`socket hang up for ${secret}`, { cause: root });
  const error = make(`request to ${secret} failed: ${secret}`);
  Object.assign(error, { cause: middle, input: secret, url: secret, config: { url: secret, headers: { authorization: KEY } } });
  error.stack = `${error.name}: ${error.message}\n    at fetch (${secret})\n    at file:///${secret}`;
  return error;
}
const abortError = () => leaky((m) => Object.assign(new Error(m), { name: 'TimeoutError' }));
const networkError = () => leaky((m) => new TypeError(m));
const invalidUrlError = () => leaky((m) => Object.assign(new TypeError(`Failed to parse URL from ${m}`), { code: 'ERR_INVALID_URL' }));

/** Every way an error can be read, as one string. */
function everythingAbout(error: unknown, logs: unknown): string {
  const chain: string[] = [];
  for (let e: unknown = error, depth = 0; e !== undefined && depth < 10; depth += 1) {
    chain.push(String((e as Error).message), String((e as Error).stack), Object.getOwnPropertyNames(e).join(','));
    e = (e as { cause?: unknown }).cause;
  }
  return [chain.join('\n'), JSON.stringify(error), inspect(error, { depth: Infinity, showHidden: true, getters: true }), String(error), JSON.stringify(logs)].join('\n');
}
const expectClean = (text: string, secrets: readonly string[]) => {
  for (const secret of secrets) expect(text, secret).not.toContain(secret);
  expect(text).not.toContain('api-key');
  expect(text).not.toContain('helius-rpc.com');
  expect(text).not.toContain('ECONNREFUSED');
};

describe('what a failed transport can leave behind (Helius: the URL holds the key)', () => {
  for (const [kind, make] of [['an abort (timeout)', abortError], ['a network failure', networkError], ['an invalid-URL failure', invalidUrlError]] as const) {
    it(`${kind}: the key and the URL appear in no message, cause chain, JSON, inspect output or log line`, async () => {
      const t = testIo([make()]);
      const helius = createHeliusClient({ apiKey: KEY, io: t.io });
      const error = await helius.call('getBlockHeight', []).then(() => undefined, (e: unknown) => e);
      expect(error).toMatchObject({ name: 'UpstreamError' });
      expect((error as { cause?: unknown }).cause).toBeUndefined();
      expect(t.calls.length).toBeGreaterThan(0);
      expectClean(everythingAbout(error, t.logs), [KEY, KEYED_URL]);
    });
  }

  it('the same holds when the transport fails after a retry, and for an answer that echoes the URL', async () => {
    const t = testIo([networkError(), { status: 502, bodyText: `bad gateway for ${KEYED_URL}` } as Step, networkError()]);
    const error = await createHeliusClient({ apiKey: KEY, io: t.io }).call('getBlockHeight', []).then(() => undefined, (e: unknown) => e);
    expectClean(everythingAbout(error, t.logs), [KEY, KEYED_URL]);
  });
});

describe('every client keeps nothing from a failed fetch', () => {
  const SECRET = `https://example.invalid/?api-key=SECRET-${WALLET}`;
  const clients: [string, (io: ReturnType<typeof testIo>['io']) => Promise<unknown>][] = [
    ['CoinGecko', (io) => createCoinGeckoClient({ apiKey: 'cg-test-key', io }).tokenInfo(MINT)],
    ['Jupiter build', (io) => createJupiterBuildClient({ apiKey: 'jup-test-key', io }).build({ inputMint: MINT, outputMint: WSOL, amount: 1n, taker: WALLET, slippageBps: 100 })],
    ['Jupiter order', (io) => createJupiterOrderClient({ io }).order({ inputMint: MINT, outputMint: WSOL, amount: 1n })],
    ['PublicNode', (io) => createPublicNodeClient({ io }).getMultipleAccounts([WALLET])],
  ];
  for (const [name, call] of clients) {
    it(`${name}: abort, network and invalid-URL errors leave no secret, wallet address or URL in the thrown error or the logs`, async () => {
      for (const make of [abortError, networkError, invalidUrlError]) {
        const t = testIo([leaky((m) => make().constructor === TypeError ? new TypeError(m) : Object.assign(new Error(m), { name: 'TimeoutError' }), SECRET)]);
        const error = await call(t.io).then(() => undefined, (e: unknown) => e);
        expect(error).toMatchObject({ name: 'UpstreamError' });
        const text = everythingAbout(error, t.logs);
        expect(text).not.toContain('SECRET');
        expect(text).not.toContain('example.invalid');
        expect(text).not.toContain(WALLET);
        expect(text).not.toContain('cg-test-key');
        expect(text).not.toContain('jup-test-key');
      }
    });
  }
});

describe('the direct transport (not Next.js\'s fetch) for Helius and Jupiter build', () => {
  let server: Server;
  let base: string;
  beforeAll(async () => {
    server = createServer((req, res) => {
      const path = req.url ?? '';
      if (path.startsWith('/json')) {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          res.writeHead(200, { 'content-type': 'application/json', 'x-ratelimit-remaining': '7' });
          res.end(JSON.stringify({ method: req.method, path, body: Buffer.concat(chunks).toString('utf8'), header: req.headers['x-test'] }));
        });
      } else if (path.startsWith('/429')) {
        res.writeHead(429, { 'retry-after': '3' });
        res.end('{}');
      } else if (path.startsWith('/204')) {
        res.writeHead(204);
        res.end();
      } else if (path.startsWith('/big')) {
        res.writeHead(200);
        res.end('x'.repeat(5_000));
      } else if (path.startsWith('/hang')) {
        // never answers
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });
  const direct = (maxBytes = 1_000_000) => createDirectFetch({ maxBytes, allowInsecureLoopback: true });

  it('is not the global fetch, and carries a request like fetch does: method, headers, body, status, headers back', async () => {
    expect(direct()).not.toBe(globalThis.fetch);
    const response = await direct()(`${base}/json?q=1`, { method: 'POST', headers: { 'x-test': 'yes' }, body: '{"a":1}' });
    expect(response.status).toBe(200);
    expect(response.headers.get('x-ratelimit-remaining')).toBe('7');
    expect(await response.json()).toEqual({ method: 'POST', path: '/json?q=1', body: '{"a":1}', header: 'yes' });
    expect((await direct()(`${base}/429`)).headers.get('retry-after')).toBe('3');
    expect((await direct()(`${base}/204`)).status).toBe(204);
  });

  it('enforces the same limits as the framework path: a timeout from the signal, a size cap while streaming', async () => {
    const timeout = await direct()(`${base}/hang`, { signal: AbortSignal.timeout(80) }).then(() => undefined, (e: unknown) => e);
    expect(timeout).toMatchObject({ name: 'TimeoutError' });
    const large = await direct(1_000)(`${base}/big`).then(() => undefined, (e: unknown) => e);
    expect(large).toMatchObject({ name: 'ResponseTooLargeError' });
    const controller = new AbortController();
    controller.abort();
    await expect(direct()(`${base}/json`, { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('fails with fixed words: no URL, no address and no cause from a refused connection, a bad URL or plain HTTP', async () => {
    const failures = await Promise.all([
      direct()('http://127.0.0.1:1/never?api-key=SECRET').catch((e: unknown) => e),
      direct()('not a url with SECRET').catch((e: unknown) => e),
      createDirectFetch({ maxBytes: 10 })(`${base}/json?api-key=SECRET`).catch((e: unknown) => e), // http without the test flag
    ]);
    for (const failure of failures) {
      expect(failure).toBeInstanceOf(Error);
      const text = everythingAbout(failure, []);
      expect(text).not.toContain('SECRET');
      expect(text).not.toContain('127.0.0.1');
      expect((failure as { cause?: unknown }).cause).toBeUndefined();
    }
  });

  it('maps through sendOnce like any fetch: an oversize answer is malformed_response, a hung server is timeout', async () => {
    const io = { ...testIo([]).io, fetch: direct(1_000) };
    const { sendOnce } = await import('@core/http');
    await expect(sendOnce(io, 'x', `${base}/big`, {}, { timeoutMs: 1_000, maxBytes: 1_000 })).rejects.toMatchObject({ code: 'malformed_response' });
    await expect(sendOnce(io, 'x', `${base}/hang`, {}, { timeoutMs: 80, maxBytes: 1_000 })).rejects.toMatchObject({ code: 'timeout' });
  });
});


describe('framework settings that decide whether a URL is recorded', () => {
  it('next.config turns the dev request and fetch logging off (the dev server prints a fetch URL with its query string otherwise)', async () => {
    // @ts-expect-error the config is plain JavaScript without a declaration file
    const config = (await import('../next.config.mjs')) as { default: { logging?: unknown } };
    expect(config.default.logging).toBe(false);
  });

  it('the server I/O gives Helius and Jupiter build the direct transport, and CoinGecko the framework fetch with no-store', async () => {
    const { createServerIo } = await import('@server/io');
    const lines: unknown[] = [];
    const direct = createServerIo('direct', (l) => void lines.push(l));
    expect(direct.fetch).not.toBe(globalThis.fetch);
    const seen: RequestInit[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = ((_input: unknown, init?: RequestInit) => {
      seen.push(init ?? {});
      return Promise.resolve(new Response('{}'));
    }) as typeof fetch;
    try {
      await createServerIo('framework').fetch('https://example.invalid/', { method: 'GET' });
    } finally {
      globalThis.fetch = original;
    }
    expect(seen[0]).toMatchObject({ cache: 'no-store' });
  });
});
