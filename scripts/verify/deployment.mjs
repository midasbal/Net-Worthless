// `pnpm verify:deployment <base-url>` (roadmap R0.10): what a deployed site must look like from the outside. Keyless and read-only:
// it sends GET requests for the page, the 404 page, one static file and the scripts it names, and a few POSTs that our routes reject
// before they reach any upstream (an invalid body, a query string, a cross-site origin with an invalid body). It never calls
// CoinGecko, Helius or Jupiter through our API, and talks to no host but the one given. Safe against production.
//   pnpm verify:deployment https://<project>.vercel.app
import { pathToFileURL } from 'node:url';

import { FORBIDDEN } from '../check/bundle.mjs';

const REQUIRED_PERMISSIONS = ['camera=()', 'microphone=()', 'geolocation=()', 'payment=()', 'usb=()', 'clipboard-write=(self)'];
const HEALTH_KEYS = ['coingecko', 'helius', 'jupiter'];

const directives = (csp) => Object.fromEntries(csp.split(';').map((d) => d.trim().split(/\s+/)).filter((p) => p[0]).map(([name, ...values]) => [name, values]));

/**
 * Runs every check against `baseUrl`; returns `[{ name, status: 'PASS' | 'FAIL' | 'SKIP', detail }]`.
 * `fetchImpl` is injectable for tests (defaults to the global fetch).
 */
export async function verifyDeployment(baseUrl, fetchImpl = fetch) {
  const base = new URL(baseUrl);
  const https = base.protocol === 'https:';
  const rows = [];
  const add = (name, ok, detail = '') => rows.push({ name, status: ok ? 'PASS' : 'FAIL', detail });
  const skip = (name, detail) => rows.push({ name, status: 'SKIP', detail });
  const get = async (path, init = {}) => {
    const url = new URL(path, base);
    if (url.origin !== base.origin) throw new Error('refusing a request to another host');
    const response = await fetchImpl(url, { redirect: 'manual', signal: AbortSignal.timeout(20_000), ...init });
    return { response, text: init.method === 'HEAD' ? '' : await response.text() };
  };
  const attempt = async (name, run) => {
    try {
      await run();
    } catch (error) {
      add(name, false, `request failed (${error instanceof Error ? error.name : 'error'})`);
    }
  };

  // ---- the page ---------------------------------------------------------------------------------------------------------
  let page = null;
  await attempt('page loads', async () => {
    page = await get('/');
    const status = page.response.status;
    if (status === 401 || status === 403) add('page loads', false, `HTTP ${status}: a protected URL (Vercel Authentication?) cannot be verified from outside; use the production domain`);
    else add('page loads', status === 200, `HTTP ${status}`);
  });
  if (page && page.response.status === 200) {
    const h = (name) => page.response.headers.get(name) ?? '';
    const csp = h('content-security-policy');
    const d = directives(csp);
    const nonce = /'nonce-([^']+)'/.exec(csp)?.[1];
    add('CSP: a nonce and strict-dynamic, no unsafe-inline or unsafe-eval in script-src', Boolean(nonce) && (d['script-src'] ?? []).includes("'strict-dynamic'") && !(d['script-src'] ?? []).some((v) => /unsafe-/.test(v)) && !(d['style-src'] ?? []).includes("'unsafe-inline'"), csp === '' ? 'no Content-Security-Policy header' : '');
    add("CSP: frame-ancestors 'none', object-src 'none', base-uri 'none'", (d['frame-ancestors'] ?? []).join() === "'none'" && (d['object-src'] ?? []).join() === "'none'" && (d['base-uri'] ?? []).join() === "'none'");
    add('CSP: connect-src limited to self, Jupiter and PublicNode; no wildcard', (d['connect-src'] ?? []).join(' ') === "'self' https://api.jup.ag https://solana-rpc.publicnode.com", (d['connect-src'] ?? []).join(' '));
    if (https) add('Strict-Transport-Security', /max-age=\d{7,}/.test(h('strict-transport-security')), h('strict-transport-security'));
    else skip('Strict-Transport-Security', 'HTTP base URL: sent over HTTPS only');
    add('Referrer-Policy: no-referrer', h('referrer-policy') === 'no-referrer', h('referrer-policy'));
    add('X-Content-Type-Options: nosniff', h('x-content-type-options') === 'nosniff', h('x-content-type-options'));
    add('Permissions-Policy denies the unused features', REQUIRED_PERMISSIONS.every((p) => h('permissions-policy').includes(p)), h('permissions-policy') === '' ? 'header missing' : '');
    add('Cross-Origin-Opener-Policy: same-origin', h('cross-origin-opener-policy') === 'same-origin', h('cross-origin-opener-policy'));
    add('X-Frame-Options: DENY', h('x-frame-options') === 'DENY', h('x-frame-options'));
    add('page is not cacheable by shared caches', /no-store|private/.test(h('cache-control')), h('cache-control'));
    add('no cookie is set', page.response.headers.get('set-cookie') === null);

    const tags = [...page.text.matchAll(/<script\b[^>]*>/gi)].map((m) => m[0]);
    const nonced = tags.filter((t) => nonce !== undefined && t.includes(`nonce="${nonce}"`));
    add('every <script> carries the CSP nonce', tags.length > 0 && nonced.length === tags.length, `${nonced.length} of ${tags.length}`);

    // ---- the scripts: no source map, no key name, no server origin ----------------------------------------------------------
    const sources = [...new Set(tags.map((t) => /\bsrc="([^"]+)"/.exec(t)?.[1]).filter(Boolean))];
    const external = sources.filter((s) => new URL(s, base).origin !== base.origin);
    add('every script comes from this origin', external.length === 0, external.length === 0 ? `${sources.length} files` : `${external.length} from elsewhere`);
    const bodies = [{ name: 'the page', text: page.text }];
    const mapsServed = [];
    for (const src of sources.filter((s) => !external.includes(s))) {
      await attempt(`script ${src}`, async () => {
        const script = await get(src);
        bodies.push({ name: 'a script', text: script.text });
        if (/\/\/[#@]\s*sourceMappingURL=/.test(script.text.slice(-400))) mapsServed.push('a sourceMappingURL comment');
        const map = await get(`${src}.map`);
        if (map.response.status === 200 && !/text\/html/.test(map.response.headers.get('content-type') ?? '')) mapsServed.push('a .map file');
      });
    }
    add('no source map is served', mapsServed.length === 0, mapsServed.length === 0 ? '' : `${mapsServed.length} found`);
    const leaks = new Set();
    for (const { text } of bodies) for (const { rule, text: needle } of FORBIDDEN) if (text.includes(needle)) leaks.add(rule);
    add('no key name or server origin in the page or its scripts', leaks.size === 0, [...leaks].join(', '));
  }

  // ---- the 404 page and a static file ------------------------------------------------------------------------------------
  await attempt('404 page', async () => {
    const missing = await get('/this-page-does-not-exist');
    const csp = missing.response.headers.get('content-security-policy') ?? '';
    add('the 404 page has the nonce policy and the headers', missing.response.status === 404 && /'nonce-/.test(csp) && missing.response.headers.get('referrer-policy') === 'no-referrer' && missing.response.headers.get('x-content-type-options') === 'nosniff', `HTTP ${missing.response.status}`);
  });
  if (page && page.response.status === 200) {
    const chunk = /\bsrc="(\/_next\/static\/[^"]+\.js)"/.exec(page.text)?.[1];
    if (chunk) {
      await attempt('static file', async () => {
        const file = await get(chunk, { method: 'HEAD' });
        const h = (n) => file.response.headers.get(n) ?? '';
        add('a static file carries the static headers (framing denied, nosniff, no-referrer)', file.response.status === 200 && h('content-security-policy').includes("frame-ancestors 'none'") && h('x-content-type-options') === 'nosniff' && h('referrer-policy') === 'no-referrer');
      });
    }
  }

  // ---- the API: rejected before any upstream -----------------------------------------------------------------------------
  await attempt('health', async () => {
    const { response, text } = await get('/api/health');
    let body = null;
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
    const states = HEALTH_KEYS.map((k) => body?.result?.[k]);
    add('/api/health answers up for every upstream', response.status === 200 && states.every((s) => s === 'up'), response.status === 200 ? states.join('/') : `HTTP ${response.status}`);
    add('/api/health says nothing but up or degraded per upstream', body !== null && JSON.stringify(Object.keys(body)) === '["result"]' && JSON.stringify(Object.keys(body.result ?? {}).sort()) === JSON.stringify([...HEALTH_KEYS].sort()));
  });
  const typed = async (name, path, init, status, code) => {
    await attempt(name, async () => {
      const { response, text } = await get(path, init);
      let body = null;
      try {
        body = JSON.parse(text);
      } catch {
        body = null;
      }
      add(name, response.status === status && body?.error?.code === code && response.headers.get('cache-control') === 'no-store', `HTTP ${response.status} ${body?.error?.code ?? 'no typed error'} ${response.headers.get('cache-control') ?? ''}`.trim());
    });
  };
  const json = { 'content-type': 'application/json' };
  await typed('a body that is not JSON is a typed 400, no-store', '/api/rpc', { method: 'POST', headers: json, body: '{' }, 400, 'bad_request');
  await typed('a request that is not JSON-typed is a typed 415, no-store', '/api/rpc', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' }, 415, 'unsupported_media_type');
  await typed('a POST route refuses a query string (400)', '/api/rpc?probe=1', { method: 'POST', headers: json, body: '{}' }, 400, 'query_not_allowed');
  await typed('a POST route refuses GET, even with a query (405)', '/api/rpc?probe=1', { method: 'GET' }, 405, 'method_not_allowed');
  await typed('a cross-site POST is refused (403), before its body is read', '/api/rpc', { method: 'POST', headers: { ...json, 'sec-fetch-site': 'cross-site', origin: 'https://cross-site.invalid' }, body: '{}' }, 403, 'cross_origin');
  return rows;
}

export function formatTable(rows) {
  const width = Math.max(...rows.map((r) => r.name.length));
  return rows.map((r) => `${r.status.padEnd(4)}  ${r.name.padEnd(width)}${r.detail ? `  ${r.detail}` : ''}`).join('\n');
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const target = process.argv[2];
  if (!target || !/^https?:\/\//.test(target)) {
    console.error('usage: pnpm verify:deployment <base-url>   (for example https://net-worthless.vercel.app, or http://localhost:3000 for a local production build)');
    process.exit(2);
  }
  const rows = await verifyDeployment(target);
  console.log(formatTable(rows));
  const failed = rows.filter((r) => r.status === 'FAIL').length;
  console.log(`\nverify:deployment ${target}: ${rows.length - failed - rows.filter((r) => r.status === 'SKIP').length} passed, ${failed} failed, ${rows.filter((r) => r.status === 'SKIP').length} skipped`);
  process.exit(failed === 0 ? 0 : 1);
}
