// `pnpm verify:deployment`: the verifier passes a site that is right, fails each way a site can be wrong, and sends only what is safe.
// The site here is an in-process fake built from the product's own header constants; the real thing is run against a local
// production build by hand (BUILD_NOTES R0.10).
import { describe, expect, it } from 'vitest';

import { HSTS, pageCsp, PERMISSIONS_POLICY, STATIC_SECURITY_HEADERS } from '@core/security-headers';

import { formatTable, verifyDeployment } from '../scripts/verify/deployment.mjs';

const NONCE = 'AAAAAAAAAAAAAAAAAAAAAA==';
type Handler = (url: URL, init: RequestInit) => Response | undefined;

const lower = (headers: Readonly<Record<string, string>>) => Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
const pageHeaders = (csp = pageCsp(NONCE, { development: false, https: true })): Record<string, string> => ({
  ...lower(STATIC_SECURITY_HEADERS),
  'content-security-policy': csp,
  'strict-transport-security': HSTS,
  'permissions-policy': PERMISSIONS_POLICY,
  'cache-control': 'private, no-cache, no-store, max-age=0, must-revalidate',
  'content-type': 'text/html',
});
const html = (scripts: string[], nonce = NONCE) => `<html><head>${scripts.map((s) => `<script src="${s}" nonce="${nonce}" async></script>`).join('')}<script nonce="${nonce}">1</script></head><body>x</body></html>`;
const api = (status: number, error: string): Response => new Response(JSON.stringify({ error: { code: error, message: 'x' } }), { status, headers: { 'cache-control': 'no-store', 'content-type': 'application/json' } });

/** A site that is right; `override` replaces any of its answers. */
function site(override: Handler = () => undefined) {
  const requests: { url: string; method: string; body: string | undefined }[] = [];
  const fetchImpl = (async (input: URL | string, init: RequestInit = {}) => {
    const url = new URL(String(input));
    requests.push({ url: url.href, method: init.method ?? 'GET', body: typeof init.body === 'string' ? init.body : undefined });
    const custom = override(url, init);
    if (custom) return custom;
    const { pathname, search } = url;
    const method = init.method ?? 'GET';
    if (pathname === '/') return new Response(html(['/_next/static/chunks/a.js', '/_next/static/chunks/b.js']), { status: 200, headers: pageHeaders() });
    if (pathname === '/this-page-does-not-exist') return new Response('nope', { status: 404, headers: pageHeaders() });
    if (pathname.endsWith('.js.map')) return new Response('not found', { status: 404, headers: { 'content-type': 'text/html' } });
    if (pathname.startsWith('/_next/static/')) return new Response(method === 'HEAD' ? null : '(self.TURBOPACK=[]).push(1)', { status: 200, headers: lower(STATIC_SECURITY_HEADERS) });
    if (pathname === '/api/health') return new Response(JSON.stringify({ result: { coingecko: 'up', helius: 'up', jupiter: 'up' } }), { status: 200, headers: { 'cache-control': 'no-store' } });
    if (pathname === '/api/rpc') {
      const headers = new Headers(init.headers);
      if (method === 'GET') return api(405, 'method_not_allowed');
      if (search !== '') return api(400, 'query_not_allowed');
      if (headers.get('sec-fetch-site') === 'cross-site') return api(403, 'cross_origin');
      if (!/^application\/json/.test(headers.get('content-type') ?? '')) return api(415, 'unsupported_media_type');
      return api(400, 'bad_request');
    }
    return new Response('?', { status: 404 });
  }) as typeof fetch;
  return { fetchImpl, requests };
}

const run = async (override?: Handler, base = 'https://nw.example') => {
  const { fetchImpl, requests } = site(override);
  return { rows: await verifyDeployment(base, fetchImpl), requests };
};
const failed = (rows: { name: string; status: string }[]) => rows.filter((r) => r.status === 'FAIL').map((r) => r.name);

describe('verify:deployment', () => {
  it('passes a site that is right, and prints a table', async () => {
    const { rows } = await run();
    expect(failed(rows)).toEqual([]);
    expect(rows.length).toBeGreaterThanOrEqual(24);
    expect(formatTable(rows).split('\n')).toHaveLength(rows.length);
    expect(formatTable(rows)).toMatch(/^PASS {2}page loads/);
  });

  it('skips only the HSTS check, and only for an http base (a local production build)', async () => {
    const local = await run(undefined, 'http://localhost:3000');
    expect(local.rows.filter((r) => r.status === 'SKIP').map((r) => r.name)).toEqual(['Strict-Transport-Security']);
    expect(failed(local.rows)).toEqual([]);
  });

  it('makes no upstream call through our API: only GETs of pages and files, and POSTs our routes reject before an upstream', async () => {
    const { requests } = await run();
    expect(new Set(requests.map((r) => new URL(r.url).origin))).toEqual(new Set(['https://nw.example']));
    const posts = requests.filter((r) => r.method === 'POST');
    expect(posts.length).toBeGreaterThanOrEqual(4);
    for (const post of posts) {
      expect(new URL(post.url).pathname).toBe('/api/rpc');
      expect(['{', '{}']).toContain(post.body); // an invalid or empty body: nothing that names a method or an address
    }
    for (const request of requests.filter((r) => new URL(r.url).pathname.startsWith('/api/'))) expect(['/api/health', '/api/rpc']).toContain(new URL(request.url).pathname);
    expect(requests.some((r) => /owner|mint|transaction|getBalance/.test(`${r.url}${r.body ?? ''}`))).toBe(false);
  });

  it.each([
    ['a script without the nonce', (u: URL) => (u.pathname === '/' ? new Response(html(['/_next/static/chunks/a.js']).replace(`nonce="${NONCE}" async`, 'async'), { status: 200, headers: pageHeaders() }) : undefined), 'every <script> carries the CSP nonce'],
    ['a wrong nonce', (u: URL) => (u.pathname === '/' ? new Response(html(['/_next/static/chunks/a.js'], 'BBBBBBBBBBBBBBBBBBBBBB=='), { status: 200, headers: pageHeaders() }) : undefined), 'every <script> carries the CSP nonce'],
    ['unsafe-inline in script-src', (u: URL) => (u.pathname === '/' ? new Response(html([]), { status: 200, headers: pageHeaders(pageCsp(NONCE, { development: false, https: true }).replace("'strict-dynamic'", "'strict-dynamic' 'unsafe-inline'")) }) : undefined), 'CSP: a nonce and strict-dynamic, no unsafe-inline or unsafe-eval in script-src'],
    ['unsafe-eval in script-src', (u: URL) => (u.pathname === '/' ? new Response(html([]), { status: 200, headers: pageHeaders(pageCsp(NONCE, { development: false, https: true }).replace("'strict-dynamic'", "'strict-dynamic' 'unsafe-eval'")) }) : undefined), 'CSP: a nonce and strict-dynamic, no unsafe-inline or unsafe-eval in script-src'],
    ['a wider connect-src', (u: URL) => (u.pathname === '/' ? new Response(html([]), { status: 200, headers: pageHeaders(pageCsp(NONCE, { development: false, https: true }).replace("connect-src 'self'", "connect-src 'self' https://x.example")) }) : undefined), 'CSP: connect-src limited to self, Jupiter and PublicNode; no wildcard'],
    ['framing allowed', (u: URL) => (u.pathname === '/' ? new Response(html([]), { status: 200, headers: pageHeaders(pageCsp(NONCE, { development: false, https: true }).replace("frame-ancestors 'none'", 'frame-ancestors *')) }) : undefined), "CSP: frame-ancestors 'none', object-src 'none', base-uri 'none'"],
    ['no HSTS on https', (u: URL) => (u.pathname === '/' ? new Response(html([]), { status: 200, headers: { ...pageHeaders(), 'strict-transport-security': '' } }) : undefined), 'Strict-Transport-Security'],
    ['a referrer policy that leaks', (u: URL) => (u.pathname === '/' ? new Response(html([]), { status: 200, headers: { ...pageHeaders(), 'referrer-policy': 'origin' } }) : undefined), 'Referrer-Policy: no-referrer'],
    ['no nosniff', (u: URL) => (u.pathname === '/' ? new Response(html([]), { status: 200, headers: { ...pageHeaders(), 'x-content-type-options': '' } }) : undefined), 'X-Content-Type-Options: nosniff'],
    ['no permissions policy', (u: URL) => (u.pathname === '/' ? new Response(html([]), { status: 200, headers: { ...pageHeaders(), 'permissions-policy': '' } }) : undefined), 'Permissions-Policy denies the unused features'],
    ['no COOP', (u: URL) => (u.pathname === '/' ? new Response(html([]), { status: 200, headers: { ...pageHeaders(), 'cross-origin-opener-policy': 'unsafe-none' } }) : undefined), 'Cross-Origin-Opener-Policy: same-origin'],
    ['a cookie', (u: URL) => (u.pathname === '/' ? new Response(html([]), { status: 200, headers: { ...pageHeaders(), 'set-cookie': 'a=b' } }) : undefined), 'no cookie is set'],
    ['a shared-cacheable page', (u: URL) => (u.pathname === '/' ? new Response(html([]), { status: 200, headers: { ...pageHeaders(), 'cache-control': 'public, max-age=60' } }) : undefined), 'page is not cacheable by shared caches'],
    ['a script from another origin', (u: URL) => (u.pathname === '/' ? new Response(html(['https://cdn.example/x.js']), { status: 200, headers: pageHeaders() }) : undefined), 'every script comes from this origin'],
    ['a served source map', (u: URL) => (u.pathname === '/_next/static/chunks/a.js.map' ? new Response('{"version":3}', { status: 200, headers: { 'content-type': 'application/json' } }) : undefined), 'no source map is served'],
    ['a sourceMappingURL comment', (u: URL) => (u.pathname === '/_next/static/chunks/a.js' ? new Response('1;\n//# sourceMappingURL=a.js.map', { status: 200, headers: lower(STATIC_SECURITY_HEADERS) }) : undefined), 'no source map is served'],
    ['a key name in a script', (u: URL) => (u.pathname === '/_next/static/chunks/b.js' ? new Response('const k="HELIUS_API_KEY"', { status: 200 }) : undefined), 'no key name or server origin in the page or its scripts'],
    ['a server origin in a script', (u: URL) => (u.pathname === '/_next/static/chunks/b.js' ? new Response('fetch("https://mainnet.helius-rpc.com")', { status: 200 }) : undefined), 'no key name or server origin in the page or its scripts'],
    ['a key name in the page', (u: URL) => (u.pathname === '/' ? new Response(`${html([])}<!-- COINGECKO_API_KEY -->`, { status: 200, headers: pageHeaders() }) : undefined), 'no key name or server origin in the page or its scripts'],
    ['a 404 page without the nonce policy', (u: URL) => (u.pathname === '/this-page-does-not-exist' ? new Response('x', { status: 404 }) : undefined), 'the 404 page has the nonce policy and the headers'],
    ['a static file without the static headers', (u: URL) => (u.pathname === '/_next/static/chunks/a.js' && !u.search ? new Response(null, { status: 200 }) : undefined), 'a static file carries the static headers (framing denied, nosniff, no-referrer)'],
    ['a degraded upstream', (u: URL) => (u.pathname === '/api/health' ? new Response(JSON.stringify({ result: { coingecko: 'up', helius: 'degraded', jupiter: 'up' } }), { status: 200 }) : undefined), '/api/health answers up for every upstream'],
    ['upstream details in health', (u: URL) => (u.pathname === '/api/health' ? new Response(JSON.stringify({ result: { coingecko: 'up', helius: 'up', jupiter: 'up' }, url: 'x' }), { status: 200 }) : undefined), '/api/health says nothing but up or degraded per upstream'],
    ['a 500 for a bad body', (u: URL, i: RequestInit) => (u.pathname === '/api/rpc' && i.method === 'POST' && i.body === '{' ? new Response('boom', { status: 500 }) : undefined), 'a body that is not JSON is a typed 400, no-store'],
    ['an error that may be cached', (u: URL, i: RequestInit) => (u.pathname === '/api/rpc' && i.method === 'POST' && i.body === '{' ? new Response(JSON.stringify({ error: { code: 'bad_request' } }), { status: 400, headers: { 'cache-control': 'public' } }) : undefined), 'a body that is not JSON is a typed 400, no-store'],
    ['a query string accepted by a POST route', (u: URL, i: RequestInit) => (u.pathname === '/api/rpc' && i.method === 'POST' && u.search !== '' ? api(400, 'bad_request') : undefined), 'a POST route refuses a query string (400)'],
    ['a cross-site POST that is not refused', (u: URL, i: RequestInit) => (u.pathname === '/api/rpc' && new Headers(i.headers).get('sec-fetch-site') === 'cross-site' ? api(400, 'bad_request') : undefined), 'a cross-site POST is refused (403), before its body is read'],
  ] as const)('fails %s', async (_what, override, row) => {
    const { rows } = await run(override as Handler);
    expect(failed(rows)).toEqual([row]);
  });

  it('fails a page with no Content-Security-Policy on every CSP row and on the nonce', async () => {
    const { rows } = await run((u) => (u.pathname === '/' ? new Response(html([]), { status: 200, headers: { ...pageHeaders(), 'content-security-policy': '' } }) : undefined));
    expect(failed(rows)).toEqual(expect.arrayContaining(['CSP: a nonce and strict-dynamic, no unsafe-inline or unsafe-eval in script-src', "CSP: frame-ancestors 'none', object-src 'none', base-uri 'none'", 'every <script> carries the CSP nonce']));
    expect(rows.find((r) => r.name.startsWith('CSP: a nonce'))?.detail).toBe('no Content-Security-Policy header');
  });

  it('says why a protected URL cannot be verified, and reports a site that does not answer without throwing', async () => {
    const protectedSite = await run((u) => (u.pathname === '/' ? new Response('Authentication Required', { status: 401 }) : undefined));
    expect(protectedSite.rows.find((r) => r.name === 'page loads')?.detail).toMatch(/protected URL/);
    const down = await verifyDeployment('https://down.example', (async () => {
      throw new TypeError('fetch failed');
    }) as typeof fetch);
    expect(failed(down).length).toBeGreaterThan(0);
    expect(formatTable(down)).not.toContain('fetch failed');
  });
});
