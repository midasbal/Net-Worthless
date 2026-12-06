// Roadmap R0.8: the Content-Security-Policy and the other headers, on a page, on an API answer and in the static configuration.
import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { IMAGE_HOSTS, INDEPENDENT_RPC_ORIGIN, UPSTREAM } from '@core/constants';
import { API_CSP, HSTS, newNonce, pageCsp, PERMISSIONS_POLICY, STATIC_SECURITY_HEADERS } from '@core/security-headers';

import { config as proxyConfig, proxy } from '../src/proxy';
// @ts-expect-error the configuration is plain JavaScript without a declaration file
import nextConfig from '../next.config.mjs';

const directives = (csp: string): Record<string, string[]> => Object.fromEntries(csp.split(';').map((d) => d.trim().split(/\s+/)).map(([name, ...values]) => [name, values]));
const NONCE = 'AAAAAAAAAAAAAAAAAAAAAA==';

afterEach(() => vi.unstubAllEnvs());

describe('the page policy', () => {
  const prod = directives(pageCsp(NONCE, { development: false, https: true }));

  it('runs scripts only by nonce and strict-dynamic: no unsafe-inline, no unsafe-eval, no host or scheme wildcard anywhere', () => {
    expect(prod['script-src']).toEqual(["'self'", `'nonce-${NONCE}'`, "'strict-dynamic'"]);
    const all = pageCsp(NONCE, { development: false, https: true });
    expect(all).not.toMatch(/unsafe-inline|unsafe-eval|\*|data:|blob:|http:/);
    expect(prod['style-src']).toEqual(["'self'", `'nonce-${NONCE}'`]);
  });

  it('allows the network only where the product needs it: our API, Jupiter\'s keyless quotes and PublicNode\'s sale check', () => {
    expect(prod['connect-src']).toEqual(["'self'", UPSTREAM.jupiter.origin, INDEPENDENT_RPC_ORIGIN]);
    expect(prod['img-src']).toEqual(["'self'", ...IMAGE_HOSTS.map((h) => `https://${h}`)]);
    expect(prod['default-src']).toEqual(["'none'"]);
    expect(prod['font-src']).toEqual(["'self'"]);
  });

  it('forbids framing, base tags, plugins and foreign form targets', () => {
    expect([prod['frame-ancestors'], prod['base-uri'], prod['object-src'], prod['form-action']]).toEqual([["'none'"], ["'none'"], ["'none'"], ["'self'"]]);
    expect(prod['upgrade-insecure-requests']).toEqual([]);
    expect(directives(pageCsp(NONCE, { development: false, https: false }))['upgrade-insecure-requests']).toBeUndefined();
  });

  it('development adds unsafe-eval and local sockets, nothing else', () => {
    const dev = directives(pageCsp(NONCE, { development: true, https: false }));
    expect(dev['script-src']).toEqual([...(prod['script-src'] ?? []), "'unsafe-eval'"]);
    expect(dev['connect-src']?.slice(0, 3)).toEqual(prod['connect-src']);
  });

  it('a nonce is 128 random bits, new every time', () => {
    const seen = new Set(Array.from({ length: 200 }, () => newNonce()));
    expect(seen.size).toBe(200);
    expect(Buffer.from([...seen][0] ?? '', 'base64')).toHaveLength(16);
    expect(newNonce(() => new Uint8Array(16))).toBe('AAAAAAAAAAAAAAAAAAAAAA==');
  });
});

describe('the proxy', () => {
  const page = (url = 'https://app.test/', headers: Record<string, string> = {}) => proxy(new NextRequest(url, { headers }));

  it('a page: a nonce-based policy whose nonce is also handed to the renderer, and every other header', () => {
    vi.stubEnv('NODE_ENV', 'production');
    const response = page();
    const csp = response.headers.get('content-security-policy') ?? '';
    const nonce = /'nonce-([^']+)'/.exec(csp)?.[1] ?? '';
    expect(nonce).toHaveLength(24);
    expect(csp).toBe(pageCsp(nonce, { development: false, https: true }));
    // The request the renderer sees carries the same policy and the nonce.
    expect(response.headers.get('x-middleware-request-content-security-policy')).toBe(csp);
    expect(response.headers.get('x-middleware-request-x-nonce')).toBe(nonce);
    expect(response.headers.get('referrer-policy')).toBe('no-referrer');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('x-frame-options')).toBe('DENY');
    expect(response.headers.get('cross-origin-opener-policy')).toBe('same-origin');
    expect(response.headers.get('permissions-policy')).toBe(PERMISSIONS_POLICY);
    expect(response.headers.get('strict-transport-security')).toBe(HSTS);
    expect(response.headers.get('set-cookie')).toBeNull();
  });

  it('every request gets its own nonce', () => {
    const nonces = new Set(Array.from({ length: 20 }, () => /'nonce-([^']+)'/.exec(page().headers.get('content-security-policy') ?? '')?.[1]));
    expect(nonces.size).toBe(20);
  });

  it('an API answer: the closed policy and the same other headers', () => {
    vi.stubEnv('NODE_ENV', 'production');
    const response = page('https://app.test/api/rpc');
    expect(response.headers.get('content-security-policy')).toBe(API_CSP);
    expect(response.headers.get('content-security-policy')).not.toContain('nonce');
    expect(response.headers.get('referrer-policy')).toBe('no-referrer');
    expect(response.headers.get('strict-transport-security')).toBe(HSTS);
  });

  it('HSTS only in production over HTTPS; development keeps the eval allowance and no upgrade', () => {
    vi.stubEnv('NODE_ENV', 'development');
    expect(page().headers.get('strict-transport-security')).toBeNull();
    expect(page().headers.get('content-security-policy')).toContain("'unsafe-eval'");
    vi.stubEnv('NODE_ENV', 'production');
    expect(page('http://localhost:3000/').headers.get('strict-transport-security')).toBeNull();
    expect(page('http://localhost:3000/', { 'x-forwarded-proto': 'https' }).headers.get('strict-transport-security')).toBe(HSTS);
    expect(page('http://localhost:3000/').headers.get('content-security-policy')).not.toContain('upgrade-insecure-requests');
  });

  it('the matcher covers pages and the API, and leaves only Next\'s own static files to the static headers', () => {
    const [pattern] = proxyConfig.matcher;
    const re = new RegExp(`^${pattern ?? ''}$`); // path-to-regexp syntax, which is also valid regular expression syntax here
    for (const path of ['/', '/api/rpc', '/some/page', '/not-found-page']) expect(re.test(path), path).toBe(true);
    for (const path of ['/_next/static/chunks/app.js', '/_next/image', '/favicon.ico']) expect(re.test(path), path).toBe(false);
  });
});

describe('the static configuration (a path the proxy does not match: static files, the 404 page)', () => {
  it('repeats every header that needs no nonce, with the same values', async () => {
    const rules = (await nextConfig.headers()) as { source: string; headers: { key: string; value: string }[] }[];
    expect(rules).toHaveLength(1);
    expect(rules[0]?.source).toBe('/:path*');
    expect(Object.fromEntries((rules[0]?.headers ?? []).map((h) => [h.key, h.value]))).toEqual(STATIC_SECURITY_HEADERS);
  });

  it('does not announce the framework', () => {
    expect(nextConfig.poweredByHeader).toBe(false);
  });
});
