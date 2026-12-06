// R0.7 follow-up (rule X3). Next.js's patched server `fetch` puts the full URL, query string included, in its trace spans
// (`http.url`, span name), in its fetch metrics and in the dev server's fetch log. The clients whose URLs hold a secret or a
// wallet address (Helius, Jupiter build) therefore bypass it (src/server/transport.ts); this turns the dev logging off for
// everything else. The environment variable NEXT_OTEL_FETCH_DISABLED=1 and Vercel's tracing settings are in the pre-deploy
// checklist (ROADMAP R0.10).
/** @type {import('next').NextConfig} */
const config = {
  logging: false,
};

export default config;
