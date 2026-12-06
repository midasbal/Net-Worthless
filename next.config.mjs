// Server logging is off (rule X3): Next's dev fetch logging prints a request's URL with its query string, and the Helius and
// Jupiter build requests carry a key and a wallet address there. The clients for those two also bypass Next's patched fetch
// (src/server/transport.ts); see the R0.7 follow-up in planning/BUILD_NOTES.md.
//
// The headers that need no nonce are set here too (R0.8, TM GAP-6), so a path the proxy (src/proxy.ts) does not match, a static
// file or the 404 page still carries them. The values mirror STATIC_SECURITY_HEADERS in src/core/security-headers.ts; a test
// compares the two. The nonce-based Content-Security-Policy itself is set per request by the proxy.
const PERMISSIONS = [
  'accelerometer', 'autoplay', 'bluetooth', 'browsing-topics', 'camera', 'clipboard-read', 'display-capture', 'geolocation', 'gyroscope', 'hid', 'idle-detection',
  'magnetometer', 'microphone', 'midi', 'payment', 'publickey-credentials-get', 'screen-wake-lock', 'serial', 'usb', 'xr-spatial-tracking',
]
  .map((feature) => `${feature}=()`)
  .concat('clipboard-write=(self)')
  .join(', ');

const config = {
  logging: false,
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
