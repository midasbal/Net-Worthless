// Security headers on every request the matcher covers (roadmap R0.8). Next 16 calls this file `proxy` (it was `middleware`;
// see node_modules/next/dist/docs/app/guides/content-security-policy.md). Pages get a nonce-based CSP: the nonce is put in the
// request's own CSP header so Next adds it to its scripts and styles while it renders (which is why pages render dynamically).
// API answers get the closed policy. The non-nonce headers are repeated statically in next.config.mjs.
import { NextResponse, type NextRequest } from 'next/server';

import { API_CSP, HSTS, newNonce, pageCsp, STATIC_SECURITY_HEADERS } from '@core/security-headers';

export function proxy(request: NextRequest): NextResponse {
  const production = process.env['NODE_ENV'] === 'production';
  const https = request.nextUrl.protocol === 'https:' || request.headers.get('x-forwarded-proto') === 'https';
  const isApi = request.nextUrl.pathname.startsWith('/api/');

  let response: NextResponse;
  let csp: string;
  if (isApi) {
    csp = API_CSP;
    response = NextResponse.next();
  } else {
    const nonce = newNonce();
    csp = pageCsp(nonce, { development: !production, https: production && https });
    const requestHeaders = new Headers(request.headers);
    requestHeaders.set('x-nonce', nonce);
    requestHeaders.set('Content-Security-Policy', csp);
    response = NextResponse.next({ request: { headers: requestHeaders } });
  }
  for (const [name, value] of Object.entries(STATIC_SECURITY_HEADERS)) response.headers.set(name, value);
  response.headers.set('Content-Security-Policy', csp);
  if (production && https) response.headers.set('Strict-Transport-Security', HSTS);
  return response;
}

export const config = {
  // Everything except Next's static files and images (those carry the static headers from next.config.mjs).
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
