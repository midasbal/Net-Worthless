// R6.2, rule X3: the log field policy, verified as a whole. No wallet address, signed transaction, key, IP or URL with a key reaches any
// log line of any route or client, whether an upstream answers, fails or throws an error that carries its keyed URL. The vocabulary of
// the two line types is closed (their keys), and what their values may look like is checked on every line the battery writes.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { toBase64 } from '@core/solana';

import { CG_KEY, HELIUS_KEY, JUP_KEY, makeApi, request } from './support/api';
import type { Step } from './support/upstream';

const WALLET = '4mAeCBbUuRotXviibCCUQb6suij7fWoVv7sZvwvyG5XW';
const OTHER_WALLET = 'GfE9RfiszsSiXiryNM4JsuncczLoCGHqCFod2gK1kwCk';
const MINT = 'xorcaYqbXUNz3474ubUMJAdu2xgPsew3rUCe5ughT3N';
const SOL = 'So11111111111111111111111111111111111111112';
const IP = '198.51.100.99';
/** Something shaped like a signed transaction: a signature slot, then bytes. */
const SIGNED = toBase64(Uint8Array.from({ length: 400 }, (_, i) => (i * 37 + 11) % 256));
const KEYED_URL = `https://mainnet.helius-rpc.com/?api-key=${HELIUS_KEY}`;

const LINE_KEYS = new Set(['upstream', 'event', 'code', 'status', 'attempt', 'waitMs']);
const ROUTE_KEYS = new Set(['route', 'status', 'ms', 'code', 'errorClass', 'category', 'rpcCode']);
/** A value a line may hold: a short word of our own or the network's error names, never an address, a URL or a long encoded text. */
const WORD = /^[A-Za-z0-9_.:-]{1,64}$/;
const LONG_BASE58 = /[1-9A-HJ-NP-Za-km-z]{32,}/;

const leaky = (): Error => {
  const error = new TypeError(`request to ${KEYED_URL} for ${WALLET} failed`, { cause: new Error(`connect ECONNREFUSED ${KEYED_URL}`) });
  error.stack = `TypeError: x\n    at fetch (${KEYED_URL})`;
  return error;
};

/** Every route, with every kind of sensitive input, against upstreams that answer well, badly, slowly and by throwing. */
async function battery(answer: () => Step) {
  const api = makeApi({ helius: answer, coingecko: answer, jupiter: answer });
  const ip = { ip: IP };
  const body = { inputMint: MINT, outputMint: SOL, amount: '528906', taker: WALLET, slippageBps: 100 };
  await api.routes.rpc(request('POST', '/api/rpc', { method: 'getTokenAccountsByOwnerV2', owner: WALLET, program: 'token' }, ip));
  await api.routes.rpc(request('POST', '/api/rpc', { method: 'getMultipleAccounts', addresses: [WALLET, OTHER_WALLET] }, ip));
  await api.routes.rpc(request('POST', '/api/rpc', { method: 'getSignatureStatuses', signatures: ['5'.repeat(88)] }, ip));
  await api.routes.rpc(request('POST', `/api/rpc?w=${WALLET}`, { method: 'getMultipleAccounts', addresses: ['not-an-address'] }, ip));
  await api.routes.send(request('POST', '/api/send', { purpose: 'swap', user: WALLET, transaction: SIGNED, prepared: SIGNED }, ip));
  await api.routes.build(request('POST', '/api/jup/build', body, ip));
  await api.routes.tokens(request('POST', '/api/cg/tokens', { mints: [MINT, SOL] }, ip));
  await api.routes.tokenInfo(request('GET', `/api/cg/token-info?mint=${MINT}`, undefined, ip));
  await api.routes.tokenPools(request('GET', `/api/cg/token-pools?mint=${MINT}`, undefined, ip));
  await api.routes.solPrice(request('GET', '/api/cg/sol-price', undefined, ip));
  await api.routes.health(request('GET', '/api/health', undefined, ip));
  return api;
}

const answers: [string, () => Step][] = [
  ['upstreams that answer', () => ({ status: 200, body: { jsonrpc: '2.0', id: 1, result: { value: [] } } })],
  ['upstreams that refuse (401, with our key echoed back)', () => ({ status: 401, body: { error: `bad key ${HELIUS_KEY} ${CG_KEY} ${JUP_KEY}`, wallet: WALLET } })],
  ['upstreams that are down (503)', () => ({ status: 503, bodyText: `<html>${KEYED_URL} ${WALLET}</html>` })],
  ['upstreams that rate-limit (429)', () => ({ status: 429, headers: { 'retry-after': '1' }, body: { message: WALLET } })],
  ['a network that throws errors holding the keyed URL and the wallet', () => leaky()],
];

describe('no line of any route or client holds an address, a transaction, a key or a URL', () => {
  it.each(answers)('%s', async (_name, answer) => {
    const api = await battery(answer);
    const lines = [...api.t.logs, ...api.routeLogs] as unknown as Record<string, unknown>[];
    expect(lines.length).toBeGreaterThan(10);
    const text = JSON.stringify(lines);
    for (const secret of [WALLET, OTHER_WALLET, MINT, SIGNED, SIGNED.slice(0, 40), HELIUS_KEY, CG_KEY, JUP_KEY, IP, 'api-key', 'helius-rpc', 'http', '5'.repeat(20)]) expect(text, secret).not.toContain(secret);
    for (const line of lines) {
      const isRoute = 'route' in line;
      for (const [key, value] of Object.entries(line)) {
        expect((isRoute ? ROUTE_KEYS : LINE_KEYS).has(key), `a field outside the vocabulary: ${key}`).toBe(true);
        if (typeof value === 'number') expect(Number.isInteger(value), `${key} is a whole number`).toBe(true);
        else {
          expect(typeof value, key).toBe('string');
          expect(WORD.test(value as string), `${key}: ${String(value).slice(0, 20)}`).toBe(true);
          expect(LONG_BASE58.test(value as string), `${key} is not an address or a signature`).toBe(false);
        }
      }
    }
  });
});

describe('where a log can be written from', () => {
  const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => (statSync(join(dir, name)).isDirectory() ? files(join(dir, name)) : /\.(ts|tsx)$/.test(name) ? [join(dir, name)] : []));
  const src = files(new URL('../src', import.meta.url).pathname);

  it('the server writes through three places only, and the browser, core and UI write nowhere', () => {
    const writes = src.filter((f) => /\bconsole\.(log|error|warn|info|debug|trace)\b/.test(readFileSync(f, 'utf8'))).map((f) => f.replace(/^.*\/src\//, 'src/'));
    expect(writes.sort()).toEqual(['src/server/api/server-routes.ts', 'src/server/io.ts', 'src/server/startup.ts']);
  });

  it('the startup message names variables, never their values', () => {
    const text = readFileSync(new URL('../src/server/env.ts', import.meta.url), 'utf8');
    expect(text).toMatch(/variable/);
    expect(text).not.toMatch(/value:\s*(input|raw|process\.env)/);
  });

  it('a GET route’s query holds only public identifiers (a mint, a pool, a time); wallet data travels in POST bodies', () => {
    const text = readFileSync(new URL('../src/server/api/routes.ts', import.meta.url), 'utf8');
    const gets = [...text.matchAll(/method: 'GET'[^\n]*?queryParams: \[([^\]]*)\]/g)].flatMap((m) => [...(m[1] ?? '').matchAll(/'([a-z]+)'/g)].map((p) => p[1]));
    const multiline = [...text.matchAll(/method: 'GET',[\s\S]{0,400}?queryParams: \[([^\]]*)\]/g)].flatMap((m) => [...(m[1] ?? '').matchAll(/'([a-z]+)'/g)].map((p) => p[1]));
    for (const param of new Set([...gets, ...multiline])) expect(['mint', 'pool', 'before']).toContain(param);
    for (const route of text.matchAll(/method: 'POST'[^\n]*?queryParams: \[([^\]]*)\]/g)) expect(route[1]?.trim()).toBe('');
  });
});
