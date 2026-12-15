// Server logging is off (rule X3): Next's dev fetch logging prints a request's URL with its query string, and the Helius and
// Jupiter build requests carry a key and a wallet address there. The clients for those two also bypass Next's patched fetch
// (src/server/transport.ts); see the R0.7 follow-up in planning/BUILD_NOTES.md.
//
// The headers that need no nonce are set here too (R0.8, TM GAP-6), so a path the proxy (src/proxy.ts) does not match, a static
// file or the 404 page still carries them. The values mirror STATIC_SECURITY_HEADERS in src/core/security-headers.ts; a test
// compares the two. The nonce-based Content-Security-Policy itself is set per request by the proxy.
import { readdirSync, readFileSync } from 'node:fs';

const PERMISSIONS = [
  'accelerometer', 'autoplay', 'bluetooth', 'browsing-topics', 'camera', 'clipboard-read', 'display-capture', 'geolocation', 'gyroscope', 'hid', 'idle-detection',
  'magnetometer', 'microphone', 'midi', 'payment', 'publickey-credentials-get', 'screen-wake-lock', 'serial', 'usb', 'xr-spatial-tracking',
]
  .map((feature) => `${feature}=()`)
  .concat('clipboard-write=(self)')
  .join(', ');

// Figures the docs show that only a build can know: how many test files, recordings and repository checks there are, and the
// page budget check:bundle enforces. Counted here, so that no page states a number a person typed (src/ui/docs/pages.ts).
const files = (dir) => readdirSync(new URL(dir, import.meta.url), { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => entry.name);
const counts = {
  DOCS_TEST_FILES: files('./test/').filter((name) => name.endsWith('.test.ts') && !name.endsWith('.live.test.ts')).length,
  DOCS_LIVE_FILES: files('./test/live/').filter((name) => name.endsWith('.live.test.ts')).length,
  DOCS_RECORDINGS: files('./test/fixtures/').length,
  DOCS_GUARDS: [...readFileSync(new URL('./scripts/check/all.mjs', import.meta.url), 'utf8').matchAll(/from '\.\/(docs|copy|render|secrets|deps|harness|bundle)\.mjs'/g)].length,
  DOCS_BUDGET_KB: Math.ceil(JSON.parse(readFileSync(new URL('./scripts/check/bundle-budget.json', import.meta.url), 'utf8')).gzipBytesPerPage / 1024),
};

const config = {
  env: Object.fromEntries(Object.entries(counts).map(([name, count]) => [name, String(count)])),
  logging: false,
  // `next dev` would otherwise write an AGENTS.md into the repository, which check:docs and check:copy rightly refuse.
  agentRules: false,
  experimental: { agentUpgrade: false },
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'Permissions-Policy', value: PERMISSIONS },
          { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
        ],
      },
    ];
  },
};
export default config;
