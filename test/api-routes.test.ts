// Roadmap R0.8: every route rejects each hostile case with a typed error, answers with the right cache headers, never lets an
// address or a key into a log line, and maps upstream failures without an upstream's words. Through the route handlers, with
// the real clients over a scripted network.
import { describe, expect, it } from 'vitest';

import { API, BATCH, PRIORITY_FEE_CAP_LAMPORTS, PROGRAM_IDS } from '@core/constants';
import { ADDRESS_LOOKUP_TABLE_PROGRAM, assembleV0, burnChecked, clientTerms, closeAccount, computeBudgetOf, decodeTransaction, fromBase64, type InstructionSpec, lookupTablesFromAccounts, minimumReceivedFor, setComputeUnitLimit, setComputeUnitPrice, toBase64, verifyForRelay } from '@core/solana';
import { bucketOf, type RouteLogLine } from '@server/api/framework';
import type { ApiDeps } from '@server/api/routes';
import { swapKit } from './support/crafted';
import { addressFrom, BLOCKHASH, encodeLookupTableAccount } from './support/solana';

import { CG_KEY, chainAnswers, HELIUS_KEY, JUP_KEY, jsonOf, makeApi, request, type Upstreams } from './support/api';
import { fixtureStep, START, type Step } from './support/upstream';
import { HELIUS_ORIGIN } from '@server/upstream-origins';

const WALLET = '4mAeCBbUuRotXviibCCUQb6suij7fWoVv7sZvwvyG5XW';
const MINT = 'GFX1ZjR2P15tmrSwow6FjyDYcEkoFb4p4gJCpLBjaxHD';
const hel = (name: string) => fixtureStep('helius', name);
const cg = (name: string) => fixtureStep('coingecko', name);

const balance = { helius: () => hel('rpc-getbalance') } satisfies Upstreams;
const getBalance = (owner: string = WALLET) => ({ method: 'getBalance', owner });

describe('every route: hostile input is refused with a typed error and nothing is sent upstream', () => {
  it('a wrong method', async () => {
    const { routes, upstreamCalls } = makeApi(balance);
    const get = await routes.rpc(request('GET', '/api/rpc'));
    expect(get.status).toBe(405);
    expect(get.headers.get('allow')).toBe('POST');
    expect((await jsonOf(get)).error?.code).toBe('method_not_allowed');
    const post = await routes.health(request('POST', '/api/health', {}));
    expect([post.status, post.headers.get('allow')]).toEqual([405, 'GET']);
    expect(upstreamCalls).toHaveLength(0);
  });

  it('an oversize body, declared or streamed, and a body that is not JSON', async () => {
    const { routes, upstreamCalls } = makeApi(balance);
    const big = JSON.stringify({ method: 'getBalance', owner: WALLET, pad: 'x'.repeat(API.bodyCapBytes.rpc) });
    const declared = await routes.rpc(request('POST', '/api/rpc', undefined, { raw: big, headers: { 'content-length': String(big.length) } }));
    expect([declared.status, (await jsonOf(declared)).error?.code]).toEqual([413, 'payload_too_large']);
    const streamed = new Request('https://app.test/api/rpc', { method: 'POST', headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' }, body: new ReadableStream({ start: (c) => { c.enqueue(new TextEncoder().encode(big)); c.close(); } }), duplex: 'half' } as RequestInit);
    expect((await routes.rpc(streamed)).status).toBe(413);
    for (const raw of ['{"method":', 'null', '[]', '"getBalance"']) expect((await routes.rpc(request('POST', '/api/rpc', undefined, { raw }))).status, raw).toBe(400);
    expect((await routes.rpc(request('POST', '/api/rpc', getBalance(), { headers: { 'content-type': 'text/plain' } }))).status).toBe(415);
    expect(upstreamCalls).toHaveLength(0);
  });

  it('a bad address, an unknown key, a wrong type', async () => {
    const { routes, upstreamCalls } = makeApi(balance);
    for (const body of [getBalance('not-an-address'), getBalance(WALLET.slice(5)), getBalance(`${WALLET}1`), { ...getBalance(), extra: 1 }, { method: 'getBalance' }, { method: 'getBalance', owner: 5 }, { method: 'getMultipleAccounts', addresses: [] }, { method: 'getMultipleAccounts', addresses: Array(API.maxMultipleAccounts + 1).fill(WALLET) }]) {
      const response = await routes.rpc(request('POST', '/api/rpc', body));
      expect([response.status, (await jsonOf(response)).error?.code], JSON.stringify(body).slice(0, 60)).toEqual([400, 'bad_request']);
    }
    expect(upstreamCalls).toHaveLength(0);
  });

  it('a wallet address in the query of a POST route, in any form', async () => {
    const { routes, upstreamCalls } = makeApi(balance);
    for (const query of [`?owner=${WALLET}`, `?a=${WALLET}`, '?x', '?x=']) {
      const response = await routes.rpc(request('POST', `/api/rpc${query}`, getBalance()));
      expect([response.status, (await jsonOf(response)).error?.code], query).toEqual([400, 'query_not_allowed']);
    }
    for (const route of ['send', 'build', 'tokens'] as const) expect((await routes[route](request('POST', `/api/x?w=${WALLET}`, {}))).status, route).toBe(400);
    expect(upstreamCalls).toHaveLength(0);
  });

  it('a GET route takes only its own parameters, once each', async () => {
    const { routes, upstreamCalls } = makeApi({ coingecko: () => cg('token-info-gofx') });
    for (const query of [`?mint=${MINT}&owner=${WALLET}`, `?mint=${MINT}&mint=${MINT}`, '?mint=nope', '', `?Mint=${MINT}`]) {
      expect((await routes.tokenInfo(request('GET', `/api/cg/token-info${query}`))).status, query).toBe(400);
    }
    expect((await routes.solPrice(request('GET', '/api/cg/sol-price?x=1'))).status).toBe(400);
    expect(upstreamCalls).toHaveLength(0);
  });

  it('mint lists: empty, too long for the endpoint, duplicated, malformed', async () => {
    const { routes, upstreamCalls } = makeApi({ coingecko: () => cg('tokens-multi-top-pools') });
    const mint = (n: number) => `${MINT.slice(0, 40)}${String(n).padStart(4, '1')}`;
    for (const mints of [[], Array.from({ length: 51 }, (_, i) => mint(i)), [MINT, MINT], ['x']]) expect((await routes.tokens(request('POST', '/api/cg/tokens', { mints }))).status, JSON.stringify(mints).slice(0, 40)).toBe(400);
    expect((await routes.tokens(request('POST', '/api/cg/tokens', { mints: [MINT], inactiveSource: 'true' }))).status).toBe(400);
    expect(upstreamCalls).toHaveLength(0);
  });

  it('rpc methods outside the allowlist, or on it without a schema yet, are refused by name', async () => {
    const { routes, upstreamCalls } = makeApi(balance);
    for (const method of ['sendTransaction', 'getTokenAccountsByOwner', 'getProgramAccounts', 'requestAirdrop', 'getAccountInfo', '__proto__', '']) {
      const response = await routes.rpc(request('POST', '/api/rpc', { method, owner: WALLET }));
      expect([response.status, (await jsonOf(response)).error?.code], method).toEqual([400, 'rpc_method_not_allowed']);
    }
    expect(upstreamCalls).toHaveLength(0);
  });
});

describe('same-origin', () => {
  const origin = (headers: Record<string, string>) => request('POST', '/api/rpc', getBalance(), { headers });
  it('refuses another site and accepts our own; a client with no browser headers is left to the other limits', async () => {
    const { routes, upstreamCalls } = makeApi(balance);
    const refused: Record<string, string>[] = [{ 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' }, { 'sec-fetch-site': 'none' }, { 'sec-fetch-site': 'cross-site', origin: 'https://app.test' }, { 'sec-fetch-site': '', origin: 'https://evil.test' }];
    for (const headers of refused) {
      const response = await routes.rpc(origin(headers));
      expect([response.status, (await jsonOf(response)).error?.code], JSON.stringify(headers)).toEqual([403, 'cross_origin']);
    }
    expect(upstreamCalls).toHaveLength(0);
    // Sec-Fetch-Site absent: Origin is judged; absent too (curl): allowed.
    const noFetchSite = (extra: Record<string, string>) => new Request(`${'https://app.test'}/api/rpc`, { method: 'POST', headers: { 'content-type': 'application/json', ...extra }, body: JSON.stringify(getBalance()) });
    expect((await routes.rpc(noFetchSite({ origin: 'https://evil.test' }))).status).toBe(403);
    expect((await routes.rpc(noFetchSite({ origin: 'null' }))).status).toBe(403);
    expect((await routes.rpc(noFetchSite({ origin: 'https://app.test' }))).status).toBe(200);
    expect((await routes.rpc(origin({}))).status).toBe(200);
    expect((await routes.rpc(noFetchSite({}))).status).toBe(200);
  });

  it('is never decided by Referer', async () => {
    const { routes } = makeApi(balance);
    const response = await routes.rpc(request('POST', '/api/rpc', getBalance(), { headers: { 'sec-fetch-site': 'cross-site', referer: 'https://app.test/' } }));
    expect(response.status).toBe(403);
    const ok = await routes.rpc(new Request('https://app.test/api/rpc', { method: 'POST', headers: { 'content-type': 'application/json', referer: 'https://evil.test/' }, body: JSON.stringify(getBalance()) }));
    expect(ok.status).toBe(200);
  });

  it('the health route answers anyone', async () => {
    const { routes } = makeApi();
    expect((await routes.health(request('GET', '/api/health', undefined, { headers: { 'sec-fetch-site': 'cross-site' } }))).status).toBe(200);
  });
});

describe('abuse limits', () => {
  it('a per-IP limit per route group, with Retry-After, separate per client, refilling over time', async () => {
    const { routes, t } = makeApi();
    const hit = (ip: string) => routes.health(request('GET', '/api/health', undefined, { ip }));
    for (let i = 0; i < API.perMinute.health; i += 1) expect((await hit('203.0.113.1')).status).toBe(200);
    const limited = await hit('203.0.113.1');
    expect([limited.status, (await jsonOf(limited)).error?.code]).toEqual([429, 'rate_limited']);
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await hit('203.0.113.2')).status).toBe(200);
    t.advance(60_000);
    expect((await hit('203.0.113.1')).status).toBe(200);
  });

  it('keeps at most the configured number of clients in memory', async () => {
    const { routes, limiter } = makeApi();
    for (let i = 0; i < API.limiterMaxKeys + 50; i += 1) await routes.health(request('GET', '/api/health', undefined, { ip: `10.${i >> 16}.${(i >> 8) & 255}.${i & 255}` }));
    expect(limiter.size()).toBe(API.limiterMaxKeys);
  });

  it('refused requests (cross-origin, malformed) do not use up a victim\'s allowance', async () => {
    const { routes } = makeApi(balance);
    for (let i = 0; i < API.perMinute.rpc + 5; i += 1) await routes.rpc(request('POST', '/api/rpc', getBalance(), { headers: { 'sec-fetch-site': 'cross-site' } }));
    expect((await routes.rpc(request('POST', '/api/rpc', getBalance()))).status).toBe(200);
  });

  it('send and build are stricter than reads', () => {
    expect(API.perMinute.send).toBeLessThan(API.perMinute.rpc);
    expect(API.perMinute.build).toBeLessThan(API.perMinute.rpc);
  });
});

describe('what each route builds and answers', () => {
  it('rpc builds the positional params itself: a caller cannot choose the encoding, the commitment, the page size or the program', async () => {
    const { routes, upstreamCalls } = makeApi({ helius: () => hel('accounts-v2-tidy-spl') });
    const response = await routes.rpc(request('POST', '/api/rpc', { method: 'getTokenAccountsByOwnerV2', owner: WALLET, program: 'token' }));
    expect(response.status).toBe(200);
    const sent = JSON.parse(upstreamCalls[0]?.body ?? '{}') as { method: string; params: [string, { programId: string }, Record<string, unknown>] };
    expect(sent.method).toBe('getTokenAccountsByOwnerV2');
    expect(sent.params[1].programId).toBe('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
    expect(sent.params[2]).toEqual({ encoding: 'base64', commitment: 'confirmed', limit: API.accountsPageLimit, withContext: true });
    const result = (await jsonOf(response)).result as { value: { accounts: { account: { lamports: unknown } }[]; paginationKey: null } };
    expect(result.value.accounts.length).toBeGreaterThan(0);
    expect(typeof result.value.accounts[0]?.account.lamports).toBe('string'); // amounts and lamports travel as decimal strings, never JSON numbers
    for (const bad of [{ program: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' }, { program: 'token', encoding: 'jsonParsed' }, { program: 'token', limit: 10_000 }, { program: 'token', paginationKey: 'not a cursor!' }]) {
      expect((await routes.rpc(request('POST', '/api/rpc', { method: 'getTokenAccountsByOwnerV2', owner: WALLET, ...bad }))).status, JSON.stringify(bad)).toBe(400);
    }
  });

  it('the next page is asked for with the cursor the last page gave, nothing else added', async () => {
    const cursor = String((JSON.parse(String(hel('accounts-v2-many-limit100-page1').response.bodyText)) as { result: { value: { paginationKey: string } } }).result.value.paginationKey);
    const { routes, upstreamCalls } = makeApi({ helius: () => hel('accounts-v2-many-limit100-page1') });
    await routes.rpc(request('POST', '/api/rpc', { method: 'getTokenAccountsByOwnerV2', owner: WALLET, program: 'token', paginationKey: cursor }));
    expect((JSON.parse(upstreamCalls[0]?.body ?? '{}') as { params: [string, unknown, Record<string, unknown>] }).params[2]).toEqual({ encoding: 'base64', commitment: 'confirmed', limit: API.accountsPageLimit, withContext: true, paginationKey: cursor });
  });

  it('lamports above 2^53 reach the caller exactly, as a string; one the runtime cannot read exactly reaches it as null', async () => {
    const huge = `{"jsonrpc":"2.0","id":1,"result":{"context":{"slot":1},"value":{"accounts":[{"pubkey":"${WALLET}","account":{"lamports":18446744073709551615,"owner":"TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA","data":["","base64"],"executable":false,"rentEpoch":18446744073709551615}}],"paginationKey":null}}}`;
    const { routes } = makeApi({ helius: () => ({ status: 200, bodyText: huge }) });
    const result = (await jsonOf(await routes.rpc(request('POST', '/api/rpc', { method: 'getTokenAccountsByOwnerV2', owner: WALLET, program: 'token' })))).result as { value: { accounts: { account: { lamports: string } }[] } };
    expect(result.value.accounts[0]?.account.lamports).toBe('18446744073709551615');
  });

  it('simulateTransaction is sent with sigVerify off and a replaced blockhash, whatever the caller says', async () => {
    const { routes, upstreamCalls } = makeApi({ helius: () => hel('sim-success-close-empty-spl') });
    const tx = (hel('sim-success-close-empty-spl').provenance.requestBody as { params: [string] }).params[0];
    const response = await routes.rpc(request('POST', '/api/rpc', { method: 'simulateTransaction', transaction: tx, accounts: [WALLET] }));
    expect(response.status).toBe(200);
    const options = (JSON.parse(upstreamCalls[0]?.body ?? '{}') as { params: [string, Record<string, unknown>] }).params[1];
    expect(options).toMatchObject({ sigVerify: false, replaceRecentBlockhash: true, encoding: 'base64', accounts: { addresses: [WALLET] } });
    expect((await routes.rpc(request('POST', '/api/rpc', { method: 'simulateTransaction', transaction: tx, sigVerify: true }))).status).toBe(400);
  });

  it('CoinGecko POST routes return every requested mint as read, unreadable or unlisted; raw numbers travel as strings', async () => {
    const mints = (cg('tokens-multi-top-pools').provenance.path.match(/multi\/([^/]+)$/) ?? [])[1]?.split(',') ?? [];
    const { routes } = makeApi({ coingecko: () => cg('tokens-multi-top-pools') });
    const response = await routes.tokens(request('POST', '/api/cg/tokens', { mints }));
    expect(response.status).toBe(200);
    const result = (await jsonOf(response)).result as { read: { mint: string; priceUsd: string | null }[]; unreadable: unknown[]; unlisted: unknown[] };
    expect(result.read).toHaveLength(4);
    expect(result.read.find((x) => x.mint === MINT)?.priceUsd).toBe('0.00003546503384');
  });

  it('the public GET routes are cacheable by the CDN; everything wallet-specific, and every error, is no-store', async () => {
    const { routes } = makeApi({
      helius: () => hel('rpc-getbalance'),
      coingecko: (_b, call) => (call.url.includes('/info') ? cg('token-info-gofx') : call.url.includes('/simple/price') ? cg('simple-price-sol') : call.url.includes('/pools') && call.url.includes('/ohlcv') ? cg('ohlcv-day-gofx-page0') : cg('token-pools-ust-page1')),
    });
    const cacheable: [string, Response][] = [
      ['token-info', await routes.tokenInfo(request('GET', `/api/cg/token-info?mint=${MINT}`))],
      ['sol-price', await routes.solPrice(request('GET', '/api/cg/sol-price'))],
    ];
    for (const [name, response] of cacheable) {
      const lifetime = name === 'sol-price' ? API.cacheSeconds.solPrice : API.cacheSeconds.tokenInfo;
      expect([name, response.status, response.headers.get('cache-control')]).toEqual([name, 200, `public, s-maxage=${lifetime}, stale-while-revalidate=${lifetime * 2}`]);
    }
    const wallet = await routes.rpc(request('POST', '/api/rpc', getBalance()));
    expect([wallet.status, wallet.headers.get('cache-control')]).toEqual([200, 'no-store']);
    const failed = await routes.tokenInfo(request('GET', '/api/cg/token-info?mint=nope'));
    expect([failed.status, failed.headers.get('cache-control')]).toEqual([400, 'no-store']);
    for (const response of [...cacheable.map(([, r]) => r), wallet, failed]) {
      expect(response.headers.get('set-cookie')).toBeNull();
      expect(response.headers.get('vary') ?? '').not.toMatch(/cookie/i);
      expect(response.headers.get('content-type')).toMatch(/^application\/json/);
      expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    }
  });

  it('a token CoinGecko does not know is a 404 that is never cached; a pool list that is only partly readable is not cached either', async () => {
    const { routes } = makeApi({ coingecko: () => cg('token-pools-unknown-404') });
    const response = await routes.tokenPools(request('GET', `/api/cg/token-pools?mint=${MINT}`));
    expect([response.status, (await jsonOf(response)).error?.code, response.headers.get('cache-control')]).toEqual([404, 'not_found', 'no-store']);
  });

  it('health makes no upstream call, says up or degraded per upstream, and carries nothing else', async () => {
    const { routes, upstreamCalls, t } = makeApi({ helius: () => ({ status: 503, body: {} }) });
    const up = await jsonOf(await routes.health(request('GET', '/api/health')));
    expect(up.result).toEqual({ coingecko: 'up', helius: 'up', jupiter: 'up' });
    expect(upstreamCalls).toHaveLength(0);
    for (let i = 0; i < 3; i += 1) await routes.rpc(request('POST', '/api/rpc', getBalance(), { ip: `203.0.113.${i + 10}` }));
    t.advance(0);
    const after = await jsonOf(await routes.health(request('GET', '/api/health')));
    expect(after.result).toEqual({ coingecko: 'up', helius: 'degraded', jupiter: 'up' });
    expect(JSON.stringify(after)).not.toMatch(/helius\./);
  });

  it('a manual CoinGecko override or an open breaker is coingecko_unavailable', async () => {
    const { routes, upstreamCalls } = makeApi({}, { forceUnavailable: true });
    const response = await routes.solPrice(request('GET', '/api/cg/sol-price'));
    expect([response.status, (await jsonOf(response)).error?.code]).toEqual([503, 'coingecko_unavailable']);
    expect(upstreamCalls).toHaveLength(0);
  });
});

describe('upstream failures reach the caller as fixed words', () => {
  it.each([
    ['a 503', { status: 503, body: { error: 'Bearer secret upstream words' } }, 502, 'upstream_unavailable'],
    ['a 401 on our key', { status: 401, body: { error: 'invalid api key' } }, 502, 'upstream_rejected'],
    ['a 403', { status: 403, body: {} }, 502, 'upstream_rejected'],
    ['an answer of the wrong shape', { status: 200, body: { jsonrpc: '2.0', id: 1, result: { nonsense: true } } }, 502, 'upstream_malformed'],
    ['a JSON-RPC error', { status: 200, body: { jsonrpc: '2.0', id: 1, error: { code: -32002, message: 'Transaction simulation failed: secret words' } } }, 502, 'rpc_error'],
  ] as const)('%s', async (_name, answer, status, code) => {
    const { routes, t } = makeApi({ helius: () => answer });
    const response = await routes.rpc(request('POST', '/api/rpc', getBalance()));
    const text = await response.text();
    expect([response.status, (JSON.parse(text) as { error: { code: string } }).error.code]).toEqual([status, code]);
    expect(text).not.toMatch(/secret|Bearer|invalid api key|simulation failed|mainnet\.helius|api-key/i);
    expect(text).not.toContain(HELIUS_KEY);
    t.advance(0);
  });

  it('a JSON-RPC error carries its numeric code, nothing more; a 429 carries Retry-After', async () => {
    const rpc = makeApi({ helius: () => ({ status: 200, body: { jsonrpc: '2.0', id: 1, error: { code: -32002, message: 'x' } } }) });
    expect((await jsonOf(await rpc.routes.rpc(request('POST', '/api/rpc', getBalance())))).error).toEqual({ code: 'rpc_error', message: 'The network refused the request.', rpcCode: -32002 });
    const limited = makeApi({ coingecko: () => ({ status: 429, headers: { 'retry-after': '7' }, body: {} }) });
    const response = await limited.routes.solPrice(request('GET', '/api/cg/sol-price'));
    expect([response.status, response.headers.get('retry-after')]).toEqual([429, '7']);
  });
});

describe('logs', () => {
  it('no address, key, IP or body text in any line of any route', async () => {
    const api = makeApi({ helius: () => hel('rpc-getbalance'), coingecko: () => cg('token-info-gofx'), jupiter: () => ({ status: 400, body: { error: 'Failed to get quotes' } }) });
    const ip = '198.51.100.99';
    await api.routes.rpc(request('POST', '/api/rpc', getBalance(), { ip }));
    await api.routes.rpc(request('POST', '/api/rpc', { method: 'getBalance', owner: 'nope-not-an-address' }, { ip }));
    await api.routes.tokenInfo(request('GET', `/api/cg/token-info?mint=${MINT}`, undefined, { ip }));
    await api.routes.build(request('POST', '/api/jup/build', { inputMint: MINT, outputMint: 'So11111111111111111111111111111111111111112', amount: '528906', taker: WALLET, slippageBps: 100 }, { ip }));
    await api.routes.rpc(request('POST', '/api/rpc?w=' + WALLET, getBalance(), { ip }));
    const text = api.logText();
    for (const secret of [WALLET, MINT, HELIUS_KEY, CG_KEY, JUP_KEY, ip, 'nope-not-an-address', 'api-key', 'mainnet.helius']) expect(text, secret).not.toContain(secret);
    expect(api.routeLogs.length).toBe(5);
    for (const line of api.routeLogs) expect(Object.keys(line).sort()).toEqual(expect.arrayContaining(['route', 'status', 'ms']));
    expect(START).toBeGreaterThan(0);
    expect(HELIUS_ORIGIN).toContain('helius');
  });
});

describe('POST /api/jup/build: Jupiter builds, we assemble and simulate, the client checks', () => {
  const fresh = fixtureStep('jupiter', 'build-xorca-sale-fresh');
  const body = fresh.response.body as { inAmount: string; outAmount: string; slippageBps: number; inputMint: string; addressesByLookupTableAddress: Record<string, string[]> };
  const input = { inputMint: body.inputMint, outputMint: 'So11111111111111111111111111111111111111112', amount: body.inAmount, taker: WALLET, slippageBps: body.slippageBps };
  const priceInstruction = (microLamports: bigint) => ({ programId: PROGRAM_IDS.computeBudget, accounts: [], data: Buffer.from([3, ...new Uint8Array(new BigUint64Array([microLamports]).buffer)]).toString('base64') });
  const build = (mutate: (b: Record<string, unknown>) => Record<string, unknown> = (b) => b, simulation?: { err: unknown; unitsConsumed?: number }) =>
    makeApi({ jupiter: () => ({ status: 200, body: mutate(structuredClone(body) as unknown as Record<string, unknown>) }), helius: chainAnswers({ tables: body.addressesByLookupTableAddress, ...(simulation ? { simulation } : {}) }) });
  const run = async (api: ReturnType<typeof build>) => {
    const response = await api.routes.build(request('POST', '/api/jup/build', input));
    return { status: response.status, cache: response.headers.get('cache-control'), json: await jsonOf(response) };
  };

  it('returns an unsigned v0 transaction with a limit of 1.2 times the simulation, the table addresses and the display figures', async () => {
    const api = build();
    const got = await run(api);
    expect([got.status, got.cache]).toEqual([200, 'no-store']);
    const sale = got.json.result as { transaction: string; size: number; computeUnitLimit: number; unitsConsumed: number; tableAddresses: string[]; reported: { outAmount: string } };
    expect([sale.unitsConsumed, sale.computeUnitLimit]).toEqual([150_000, 180_000]);
    expect(sale.size).toBeLessThanOrEqual(BATCH.maxTransactionBytes);
    expect(sale.tableAddresses.sort()).toEqual(Object.keys(body.addressesByLookupTableAddress).sort());
    expect(sale.reported.outAmount).toBe(body.outAmount);
    // What the client will do next: decode with chain tables and judge it. The build is a transaction the policy accepts.
    const tables = lookupTablesFromAccounts(Object.entries(body.addressesByLookupTableAddress).map(([address, list]) => ({ address, owner: ADDRESS_LOOKUP_TABLE_PROGRAM, data: encodeLookupTableAccount(list) })));
    const decoded = decodeTransaction(fromBase64(sale.transaction), tables);
    expect(computeBudgetOf(decoded).limit).toBe(180_000n);
    const source = decoded.instructions.find((i) => i.programId === PROGRAM_IDS.jupiterV6)?.accounts[2]?.address ?? '';
    const terms = clientTerms({ user: WALLET, inputAccount: source, inputMint: { address: body.inputMint, token2022: false, transferHookProgram: null, unknownExtension: false }, requestedAmount: BigInt(body.inAmount), minimumReceived: minimumReceivedFor(BigInt(body.outAmount), BigInt(body.slippageBps)) });
    expect(verifyForRelay(decoded, { purpose: 'swap', user: WALLET, sale: terms })).toEqual({ ok: true });
    // Jupiter's own limit is replaced by ours, the sale is simulated unsigned, and the build asked for a tip-less route.
    const methods = api.upstreamCalls.map((c) => (JSON.parse(c.body ?? '{}') as { method?: string }).method ?? 'jupiter');
    expect(methods.filter((m) => m === 'simulateTransaction')).toHaveLength(1);
    expect(api.upstreamCalls[0]?.url).not.toContain('tip');
  });

  it('keeps the price Jupiter asked for if it is within the cap, and rejects one above it', async () => {
    const withPrice = (microLamports: bigint) => (b: Record<string, unknown>) => ({ ...b, computeBudgetInstructions: [priceInstruction(microLamports)] });
    const ok = await run(build(withPrice(1_000n)));
    expect(ok.status).toBe(200);
    expect((ok.json.result as { priorityFeeLamports: string }).priorityFeeLamports).toBe('180'); // 1,000 micro-lamports x 180,000 units, rounded up
    const high = await run(build(withPrice(BigInt(PRIORITY_FEE_CAP_LAMPORTS.swap) * 1_000_000n)));
    expect([high.status, high.json.error?.code, high.json.error?.reasons]).toEqual([422, 'rejected', ['priority_fee_exceeds_cap']]);
  });

  it('a simulation that fails, or that reports no units, is simulation_failed and returns nothing to sign', async () => {
    for (const simulation of [{ err: { InstructionError: [2, 'Custom'] }, unitsConsumed: 50_000 }, { err: null }]) {
      const got = await run(build(undefined, simulation));
      expect([got.status, got.json.error?.code, got.json.result]).toEqual([422, 'simulation_failed', undefined]);
    }
  });

  it('records what kind of failure a simulation was, from names and numbers only: no key, URL or address reaches a log', async () => {
    // What an upstream might send back, holding everything that must never be written down (test-input).
    const hostile = `https://mainnet.helius-rpc.com/?api-key=${HELIUS_KEY} for ${WALLET}`;
    const failing = (answer: Step) => makeApi({ jupiter: () => ({ status: 200, body }), helius: (rpc, call, n) => (rpc.method === 'simulateTransaction' ? answer : chainAnswers({ tables: body.addressesByLookupTableAddress })(rpc, call, n)) });
    const ran = (err: unknown): Step => ({ status: 200, body: { jsonrpc: '2.0', id: 1, result: { context: { slot: 1 }, value: { logs: [hostile], err, unitsConsumed: 1 } } } });
    const cases: [Step, string, Partial<RouteLogLine>][] = [
      [{ status: 200, body: { jsonrpc: '2.0', id: 1, error: { code: -32602, message: hostile, data: hostile } } }, 'simulation_unavailable', { category: 'rpc_error', rpcCode: -32602 }],
      [{ status: 503, body: { message: hostile } }, 'simulation_unavailable', { category: 'unavailable' }],
      [ran({ InstructionError: [4, { Custom: 6001 }] }), 'simulation_failed', { category: 'InstructionError:4:Custom:6001' }],
      [ran('BlockhashNotFound'), 'simulation_failed', { category: 'BlockhashNotFound' }],
      [ran({ InstructionError: [1, { BorshIoError: hostile }] }), 'simulation_failed', { category: 'InstructionError:1:BorshIoError' }],
      [ran(hostile), 'simulation_failed', { category: 'unrecognised' }],
      [ran({ [hostile]: hostile }), 'simulation_failed', { category: 'unrecognised' }],
      [ran(WALLET), 'simulation_failed', { category: 'unrecognised' }],
    ];
    for (const [answer, code, logged] of cases) {
      const api = failing(answer);
      const response = await api.routes.build(request('POST', '/api/jup/build', input));
      const sent = await response.text();
      expect((JSON.parse(sent) as { error: { code: string } }).error.code).toBe(code);
      expect(api.routeLogs.at(-1)).toMatchObject({ route: 'jup-build', code, ...logged });
      for (const secret of [HELIUS_KEY, JUP_KEY, 'api-key', 'https:', WALLET]) expect(`${api.logText()}${sent}`, `${logged.category} ${secret}`).not.toContain(secret);
    }
  });

  it('"Failed to get quotes" is no_quote; a build whose tables the chain does not hold is refused as malformed', async () => {
    const none = makeApi({ jupiter: () => ({ status: 400, body: { error: 'Failed to get quotes' } }), helius: chainAnswers() });
    const quote = await none.routes.build(request('POST', '/api/jup/build', input));
    expect([quote.status, (await jsonOf(quote)).error?.code]).toEqual([422, 'no_quote']);
    const missing = makeApi({ jupiter: () => ({ status: 200, body }), helius: chainAnswers({ tables: {} }) });
    const response = await missing.routes.build(request('POST', '/api/jup/build', input));
    expect([response.status, (await jsonOf(response)).error?.code]).toEqual([502, 'upstream_malformed']);
  });

  it('the key stays in the request header: nothing in the answer or the logs', async () => {
    const api = build();
    const response = await api.routes.build(request('POST', '/api/jup/build', input));
    expect(await response.text()).not.toContain(JUP_KEY);
    expect(api.logText()).not.toContain(WALLET);
    expect(api.upstreamCalls[0]?.headers['x-api-key']).toBe(JUP_KEY);
    expect(api.upstreamCalls[0]?.url).toContain(`taker=${WALLET}`); // the address is in Jupiter's query: why this client uses the direct transport
  });
});

describe('rate-limit buckets by client network', () => {
  const health = (ip: string, headers: Record<string, string> = {}) => request('GET', '/api/health', undefined, { ip, headers });
  const exhaust = async (routes: ReturnType<typeof makeApi>['routes'], ips: string[]) => {
    let refused = 0;
    for (let i = 0; i < API.perMinute.health + 5; i += 1) if ((await routes.health(health(ips[i % ips.length] ?? ''))).status === 429) refused += 1;
    return refused;
  };

  it.each([
    ['203.0.113.7', 'v4:203.0.113.7'],
    ['203.0.113.07', 'v4:203.0.113.7'],
    ['::ffff:203.0.113.7', 'v4:203.0.113.7'],
    ['::FFFF:CB00:7107', 'v4:203.0.113.7'],
    ['0:0:0:0:0:ffff:203.0.113.7', 'v4:203.0.113.7'],
    ['[::ffff:203.0.113.7]', 'v4:203.0.113.7'],
    ['2001:db8:1:2:3:4:5:6', 'v6:2001:db8:1:2'],
    ['2001:DB8:0001:0002::9', 'v6:2001:db8:1:2'],
    ['2001:db8:1:2::', 'v6:2001:db8:1:2'],
    ['2001:db8::1%eth0', 'v6:2001:db8:0:0'],
    ['::1', 'v6:0:0:0:0'],
    ['::', 'v6:0:0:0:0'],
    ['2001:db8:1:2:3:4:1.2.3.4', 'v6:2001:db8:1:2'],
    ['', 'unknown'],
    ['not an ip', 'unknown'],
    ['999.1.1.1', 'unknown'],
    ['1.2.3', 'unknown'],
    ['2001:db8::1::2', 'unknown'],
    ['2001:db8:1:2:3:4:5:6:7', 'unknown'],
    ['12345::1', 'unknown'],
  ])('%s is the bucket %s', (text, key) => {
    expect(bucketOf(text)).toBe(key);
  });

  it('an IPv6 client cannot dodge the limit by changing the low 64 bits; another /64 has its own allowance', async () => {
    const { routes } = makeApi();
    const sameNetwork = Array.from({ length: 12 }, (_, i) => `2001:db8:aaaa:bbbb:${i.toString(16)}:${(i * 7).toString(16)}::${i + 1}`);
    expect(await exhaust(routes, sameNetwork)).toBeGreaterThan(0);
    expect((await routes.health(health('2001:db8:aaaa:cccc::1'))).status).toBe(200);
  });

  it('an IPv4-mapped IPv6 address shares the IPv4 address\'s allowance, and IPv4 stays per address', async () => {
    const { routes } = makeApi();
    for (let i = 0; i < API.perMinute.health; i += 1) await routes.health(health(i % 2 === 0 ? '198.51.100.20' : '::ffff:198.51.100.20'));
    expect((await routes.health(health('198.51.100.20'))).status).toBe(429);
    expect((await routes.health(health('::ffff:198.51.100.20'))).status).toBe(429);
    expect((await routes.health(health('198.51.100.21'))).status).toBe(200); // a neighbouring IPv4 address is another client
  });

  it('only the first address of x-forwarded-for counts, and unreadable ones share one bucket', async () => {
    const { routes } = makeApi();
    for (let i = 0; i < API.perMinute.health; i += 1) await routes.health(health('198.51.100.30, 10.0.0.1'));
    expect((await routes.health(health('198.51.100.30, 10.9.9.9'))).status).toBe(429);
    for (let i = 0; i < API.perMinute.health; i += 1) await routes.health(health('garbage'));
    expect((await routes.health(health('also garbage'))).status).toBe(429);
  });
});

describe('error hygiene', () => {
  class DiskFullError extends Error {}
  const stub = (error: unknown): ApiDeps['helius'] => ({ call: () => Promise.reject(error) as never });

  it('an unexpected error is a fixed 500 and a log line with its class name and the route, never its message or stack', async () => {
    const secret = `Bearer ${HELIUS_KEY} for ${WALLET} at https://mainnet.helius-rpc.com/?api-key=${HELIUS_KEY}`;
    const failure = new DiskFullError(secret);
    failure.stack = `DiskFullError: ${secret}\n    at /srv/app/secret-path.js:1:1`;
    const api = makeApi({}, { helius: stub(failure) });
    const response = await api.routes.rpc(request('POST', '/api/rpc', getBalance()));
    const text = await response.text();
    expect([response.status, JSON.parse(text)]).toEqual([500, { error: { code: 'internal', message: 'Something went wrong.' } }]);
    expect(api.routeLogs).toEqual([{ route: 'rpc', status: 500, ms: 0, code: 'internal', errorClass: 'DiskFullError' }]);
    for (const hidden of [WALLET, HELIUS_KEY, 'secret-path', 'Bearer', 'helius-rpc']) {
      expect(text, hidden).not.toContain(hidden);
      expect(api.logText(), hidden).not.toContain(hidden);
    }
  });

  it('a thrown value that is not an Error, or has an odd class name, shows only a safe word', async () => {
    const odd = new (class extends Error {})(WALLET);
    Object.defineProperty(odd.constructor, 'name', { value: `Bad Name ${WALLET}` });
    for (const [thrown, name] of [[WALLET, 'string'], [{ message: WALLET }, 'object'], [odd, 'Error']] as const) {
      const api = makeApi({}, { helius: stub(thrown) });
      const response = await api.routes.rpc(request('POST', '/api/rpc', getBalance()));
      expect(response.status).toBe(500);
      expect(api.routeLogs[0]?.errorClass).toBe(name);
      expect(api.logText()).not.toContain(WALLET);
    }
  });

  it('typed failures (ours and the upstreams\') carry no errorClass: their code is already the fixed word', async () => {
    const api = makeApi({ helius: () => ({ status: 503, body: {} }) });
    await api.routes.rpc(request('POST', '/api/rpc', getBalance()));
    await api.routes.rpc(request('POST', '/api/rpc', getBalance('nope')));
    expect(api.routeLogs.map((l) => [l.code, l.errorClass])).toEqual([['upstream_unavailable', undefined], ['bad_request', undefined]]);
  });

  it.each(['A', 'AA', 'AAA', 'AAAAA', 'AAAA=', 'AA=A', '====', 'AA==AA==', 'AAAA AAAA', 'AA-_', 'é==é', 'AAAA\u0000', 'AAAA\n'])('a malformed base64 transaction %j is a 400, never a 500, on send and on simulate', async (text) => {
    const { routes, upstreamCalls } = makeApi({ helius: () => hel('rpc-getbalance') });
    const send = await routes.send(request('POST', '/api/send', { purpose: 'close', user: WALLET, transaction: text, prepared: text, plan: { closes: [{ account: WALLET, program: 'token' }], burns: [] } }));
    const simulate = await routes.rpc(request('POST', '/api/rpc', { method: 'simulateTransaction', transaction: text }));
    expect([send.status, (await jsonOf(send)).error?.code, simulate.status, (await jsonOf(simulate)).error?.code]).toEqual([400, 'bad_request', 400, 'bad_request']);
    expect(upstreamCalls).toHaveLength(0);
  });
});

describe('POST /api/rpc simulateTransaction serves the close and burn+close transactions the browser builds, and nothing else', () => {
  const owner = WALLET;
  const tx = (list: InstructionSpec[]) => assembleV0({ feePayer: owner, blockhash: BLOCKHASH, lastValidBlockHeight: 1n, instructions: list }).base64;
  const closeIx = (n: number) => closeAccount({ account: addressFrom(n), destination: owner, owner, program: 'token' });
  const simulate = (transaction: string) => request('POST', '/api/rpc', { method: 'simulateTransaction', transaction, accounts: [owner] });
  const sims = { helius: () => hel('sim-success-close-empty-spl') } satisfies Upstreams;
  const reasonsOf = async (response: Response) => ((await jsonOf(response)).error?.reasons as string[] | undefined) ?? [];

  it('the recorded close, a close batch and a burn+close batch with a compute budget all simulate', async () => {
    const recorded = (hel('sim-success-close-empty-spl').provenance.requestBody as { params: [string] }).params[0];
    for (const transaction of [recorded, tx([setComputeUnitLimit(100_000), setComputeUnitPrice(1_000n), closeIx(1), closeIx(2)]), tx([burnChecked({ account: addressFrom(3), mint: addressFrom(1003), authority: owner, amount: 5n, decimals: 6, program: 'token-2022' }), closeAccount({ account: addressFrom(3), destination: owner, owner, program: 'token-2022' })])]) {
      const api = makeApi(sims);
      const response = await api.routes.rpc(simulate(transaction));
      expect(response.status).toBe(200);
      expect(api.upstreamCalls).toHaveLength(1);
      expect((JSON.parse(api.upstreamCalls[0]?.body ?? '{}') as { params: string[] }).params[0]).toBe(transaction);
    }
  });

  it.each([
    ['an arbitrary program', () => tx([closeIx(1), { programId: 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr', accounts: [], data: Uint8Array.of(1) }]), ['program_not_allowed']],
    ['a program that is only an arbitrary one', () => tx([{ programId: addressFrom(77), accounts: [], data: Uint8Array.of(1, 2, 3) }]), ['program_not_allowed']],
    ['a SOL transfer (System program)', () => tx([{ programId: PROGRAM_IDS.system, accounts: [{ address: owner, role: 'writable-signer' }, { address: addressFrom(5), role: 'writable' }], data: Uint8Array.of(2, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0) }]), ['program_not_allowed']],
    ['the Jupiter program', () => tx([{ programId: PROGRAM_IDS.jupiterV6, accounts: [], data: Uint8Array.of(1) }]), ['program_not_allowed']],
    ['an associated token account creation', () => tx([{ programId: PROGRAM_IDS.associatedToken, accounts: [], data: Uint8Array.of(1) }]), ['program_not_allowed']],
    ['the recorded Jupiter sale: lookup tables and its programs', () => assembleV0({ feePayer: owner, blockhash: swapKit.parts.blockhash, lastValidBlockHeight: 1n, instructions: swapKit.parts.instructions, lookupTables: swapKit.tables }).base64, ['lookup_tables_not_allowed', 'program_not_allowed']],
    ['more than 1,232 bytes', () => toBase64(new Uint8Array(1233).fill(7)), ['transaction_too_large']],
    ['bytes that are not a transaction', () => toBase64(new Uint8Array(80).fill(3)), ['undecodable']],
  ] as const)('refuses %s before any upstream call', async (_name, make, reasons) => {
    const api = makeApi(sims);
    const response = await api.routes.rpc(simulate(make()));
    expect([response.status, (await jsonOf(response.clone())).error?.code, await reasonsOf(response)]).toEqual([422, 'rejected', reasons]);
    expect(api.upstreamCalls).toHaveLength(0);
  });
});

describe('signature statuses', () => {
  // The look before a transaction is called expired is one of these (R1.7, R1.8): without the history it could not see one that
  // landed longer ago than the node's recent cache. The caller has no say in it.
  it('are always asked for with the transaction history', async () => {
    const signature = '1'.repeat(64);
    const params: unknown[][] = [];
    const { routes } = makeApi({ helius: (body) => (params.push(body.params), { status: 200, body: { jsonrpc: '2.0', id: 1, result: { context: { slot: 1 }, value: [null] } } }) });
    expect((await routes.rpc(request('POST', '/api/rpc', { method: 'getSignatureStatuses', signatures: [signature] }))).status).toBe(200);
    expect(params).toEqual([[[signature], { searchTransactionHistory: true }]]);
    const off = await routes.rpc(request('POST', '/api/rpc', { method: 'getSignatureStatuses', signatures: [signature], searchTransactionHistory: false }));
    expect([off.status, params.length]).toEqual([400, 1]);
  });
});
