// The security headers (roadmap R0.8, planning/R08_DESIGN.md d). Pure: the proxy (src/proxy.ts) sets them per request with a
// nonce; next.config.mjs repeats the ones that need no nonce so a path the proxy does not match still carries them (TM GAP-6).
import { IMAGE_HOSTS, INDEPENDENT_RPC_ORIGIN, UPSTREAM } from './constants';

/**
 * The page policy. `'strict-dynamic'` lets the nonce'd Next scripts load their chunks; `'self'` and host sources are ignored by
 * browsers that understand it and kept for those that do not. No `'unsafe-inline'`, and `'unsafe-eval'` only in development
 * (React uses it there for debugging; the Next guide says production needs none).
 * connect-src: our API, Jupiter's keyless quotes (SPEC 4.10) and PublicNode's independent sale check (SPEC 4.6, TM GAP-10).
 * img-src: our own files and the two CoinGecko image hosts (TM GAP-4).
 */
export function pageCsp(nonce: string, options: { readonly development: boolean; readonly https: boolean }): string {
  const directives = [
    "default-src 'none'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${options.development ? " 'unsafe-eval'" : ''}`,
    `style-src 'self' 'nonce-${nonce}'`,
    `img-src 'self' ${IMAGE_HOSTS.map((host) => `https://${host}`).join(' ')}`,
    "font-src 'self'",
    `connect-src 'self' ${UPSTREAM.jupiter.origin} ${INDEPENDENT_RPC_ORIGIN}${options.development ? ' ws://localhost:* http://localhost:*' : ''}`,
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(options.https ? ['upgrade-insecure-requests'] : []),
  ];
  return directives.join('; ');
}

/** What an API answer may do: nothing but be data. */
export const API_CSP = "default-src 'none'; base-uri 'none'; frame-ancestors 'none'";

const PERMISSIONS = [
  'accelerometer', 'autoplay', 'bluetooth', 'browsing-topics', 'camera', 'clipboard-read', 'display-capture', 'geolocation', 'gyroscope', 'hid', 'idle-detection',
  'magnetometer', 'microphone', 'midi', 'payment', 'publickey-credentials-get', 'screen-wake-lock', 'serial', 'usb', 'xr-spatial-tracking',
].map((feature) => `${feature}=()`);
// Copying an address or a share text is the one feature the app uses.
export const PERMISSIONS_POLICY = [...PERMISSIONS, 'clipboard-write=(self)'].join(', ');

/**
 * The headers that need no nonce: also set statically in next.config.mjs. `frame-ancestors` is the one CSP directive that
 * works alone, so it can be repeated there without a nonce.
 */
export const STATIC_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'Content-Security-Policy': "frame-ancestors 'none'",
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': PERMISSIONS_POLICY,
  'Cross-Origin-Opener-Policy': 'same-origin',
};

/** Two years, subdomains included; no `preload`, which is hard to undo. Production over HTTPS only. */
export const HSTS = 'max-age=63072000; includeSubDomains';

/** 128 random bits, base64: unpredictable and new for every request. */
export function newNonce(randomBytes: (length: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): string {
  return btoa(String.fromCharCode(...randomBytes(16)));
}
