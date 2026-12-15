// check:bundle (roadmap R0.9, THREAT_MODEL SV-11, rule X3, SPEC 10): what the browser downloads, after `pnpm build`.
//  - no server-only module, no key variable name, no Helius or CoinGecko Pro origin, no key header, no source map
//  - no full build of zod (the client bundles `zod/mini` only) and no second copy of big.js (it is allowed through core/money)
//  - first-load JavaScript per page (gzip) stays under the budget in bundle-budget.json
// The client bundle is everything under .next/static. It reads files only; it never starts the app.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

import { finding, runCli, sorted } from './lib/report.mjs';

const GUARD = 'check:bundle';

// Each: what must not appear in a client file. Strings are matched as written in the built JavaScript.
export const FORBIDDEN = [
  { rule: 'server-module', text: 'cannot be imported from a Client Component module', message: 'the server-only package was bundled for the browser' },
  { rule: 'server-module', text: '/src/server/', message: 'a module of src/server is in a client file' },
  { rule: 'key-name', text: 'COINGECKO_API_KEY', message: 'a key variable name' },
  { rule: 'key-name', text: 'HELIUS_API_KEY', message: 'a key variable name' },
  { rule: 'key-name', text: 'JUPITER_API_KEY', message: 'a key variable name' },
  { rule: 'key-name', text: 'COINGECKO_FORCE_UNAVAILABLE', message: 'a server override variable name' },
  { rule: 'origin', text: 'helius-rpc.com', message: 'the Helius origin: only the server may call it' },
  { rule: 'origin', text: 'pro-api.coingecko.com', message: 'the CoinGecko Pro origin: only the server may call it' },
  { rule: 'key-header', text: 'x-cg-pro-api-key', message: 'the CoinGecko key header' },
  { rule: 'key-header', text: 'x-api-key', message: 'a key header: the browser calls Jupiter keyless (SPEC 4.10)' },
  { rule: 'key-url', text: 'api-key=', message: 'a key in a URL' },
  { rule: 'full-zod', text: 'ZodRealError', message: 'the full build of zod: client code imports zod/mini (R0.3)' },
];
const BIG_JS = '[big.js] ';

// R6.1 (planning/R61_SECURITY.md): what must be in no file of the production build, client or server: test-only code and the
// demo wallet's key material (the signer for the seeded wallet, the keypair folder, the published test seeds, the wallet's address)
// and a build machine's absolute paths. The server output may name the Helius origin and the key variables (it calls Helius); it
// may not name these.
export const TEST_ONLY = [
  { rule: 'test-only', text: 'test-wallet-signer', message: 'the test-only signer of the seeded wallet' },
  { rule: 'test-only', text: 'wallet-double', message: 'the test double of a wallet' },
  { rule: 'test-only', text: '.keypairs', message: 'the keypair folder' },
  { rule: 'test-only', text: 'test-wallet.json', message: 'the test wallet\'s key file' },
  { rule: 'test-only', text: 'tools/seed', message: 'the seed tool\'s folder' },
  { rule: 'test-only', text: 'HFMsAo7e8euZUpPr2bRPYj1GRwictFXoQUzQHVSZqcvX', message: 'the seeded wallet\'s address' },
  { rule: 'test-only', text: '9d61b19deffd5a60', message: 'a published test seed (RFC 8032)' },
  { rule: 'build-path', text: '/root/long-tail', message: 'the build machine\'s absolute path' },
];

// The one exception, the builder's decision of 15 Dec 2026: the seeded wallet is offered as an example wallet, so its address is
// in the build as that entry's `id`, `address` pair. Exactly that pair, in either quote style, is set aside before the address is
// looked for. The address anywhere else, and every other needle, still fails.
const SEEDED_WALLET = 'HFMsAo7e8euZUpPr2bRPYj1GRwictFXoQUzQHVSZqcvX';
const SEEDED_CHIP = new RegExp(`\\bid: ?(["'])demo\\1, ?address: ?(["'])${SEEDED_WALLET}\\2`, 'g');
const searched = (text, needle) => (needle === SEEDED_WALLET ? text.replace(SEEDED_CHIP, '') : text);

const walkFiles = (dir) =>
  readdirSync(dir)
    .sort()
    .flatMap((name) => {
      const path = join(dir, name);
      return statSync(path).isDirectory() ? walkFiles(path) : [path];
    });

/**
 * A client-reference manifest writes most paths as a prefix variable and a name (`const p0 = "/_next/static/chunks/"` ... `p0+"x.js"`):
 * those are joined here, as text (the file is never run), so that the paths can be read. `unresolved` counts concatenations whose
 * variable was not found: then the list would be short, and the guard says so instead of counting too little.
 */
export function expandManifest(text) {
  const prefixes = new Map();
  for (const m of text.matchAll(/(?:\bconst\s+|,\s*)([A-Za-z_$][\w$]*)\s*=\s*"([^"\\]*\/)"/g)) prefixes.set(m[1], m[2]);
  let unresolved = 0;
  const out = text.replace(/(?<![\w$."])([A-Za-z_$][\w$]*)\+"((?:[^"\\]|\\.)*)"/g, (whole, name, rest) => {
    const prefix = prefixes.get(name);
    if (prefix === undefined) {
      unresolved += 1;
      return whole;
    }
    return `"${prefix}${rest}"`;
  });
  return { text: out, unresolved };
}

const manifestOf = (next, routeKey) => {
  const dir = routeKey.replace(/^\//, '');
  const file = join(next, `server/app/${dir.slice(0, -'page'.length)}page_client-reference-manifest.js`);
  return expandManifest(existsSync(file) ? readFileSync(file, 'utf8') : '');
};

/** The chunks one page loads: the root files, its own bootstrap chunks, and the client chunks its manifest names. */
export function pageChunks(next, routeKey) {
  const dir = routeKey.replace(/^\//, '');
  const read = (rel) => (existsSync(join(next, rel)) ? readFileSync(join(next, rel), 'utf8') : '');
  const files = new Set();
  const build = read(`server/app/${dir}/build-manifest.json`);
  if (build) {
    const manifest = JSON.parse(build);
    for (const f of manifest.rootMainFiles ?? []) files.add(f);
    for (const entry of Object.values(manifest.pagesChunkGroupBootstrapParams ?? {})) for (const f of entry.otherChunks ?? []) files.add(f);
  }
  // Both ways a path is written there: as the browser asks for it, and relative to the build.
  for (const m of manifestOf(next, routeKey).text.matchAll(/"(?:\/_next\/)?(static\/[^"]+\.js)"/g)) files.add(m[1] ?? '');
  return [...files].filter((f) => f.endsWith('.js')).sort();
}

export async function check(root, options = {}) {
  const findings = [];
  const notes = [];
  const next = join(root, '.next');
  if (!existsSync(join(next, 'BUILD_ID'))) return { findings: [finding(GUARD, 'no-build', '.next', 'there is no production build: run pnpm build first')], notes };
  const statics = join(next, 'static');
  const budget = JSON.parse(readFileSync(options.budgetFile ?? fileURLToPath(new URL('./bundle-budget.json', import.meta.url)), 'utf8')).gzipBytesPerPage;

  let bigJsCopies = 0;
  for (const file of existsSync(statics) ? walkFiles(statics) : []) {
    const rel = posix.join('.next', ...file.slice(next.length + 1).split(/[\\/]/));
    if (file.endsWith('.map')) findings.push(finding(GUARD, 'source-map', rel, 'a source map in the client output would publish our sources'));
    if (!/\.(?:js|css|json|html|txt)$/.test(file)) continue;
    const text = readFileSync(file, 'utf8');
    const reported = new Set();
    for (const { rule, text: needle, message } of FORBIDDEN) {
      if (text.includes(needle) && !reported.has(`${rule}:${needle}`)) {
        reported.add(`${rule}:${needle}`);
        findings.push(finding(GUARD, rule, rel, message));
      }
    }
    if (text.includes(BIG_JS)) bigJsCopies += 1;
  }
  // Test-only code and key material: in no file of the output, client or server, source maps included.
  for (const dir of [statics, join(next, 'server')]) {
    for (const file of existsSync(dir) ? walkFiles(dir) : []) {
      if (!/\.(?:js|mjs|cjs|css|json|html|txt|map|rsc|nft\.json)$/.test(file)) continue;
      const text = readFileSync(file, 'utf8');
      const rel = posix.join('.next', ...file.slice(next.length + 1).split(/[\\/]/));
      for (const { rule, text: needle, message } of TEST_ONLY) if (searched(text, needle).includes(needle)) findings.push(finding(GUARD, rule, rel, message));
    }
  }
  if (bigJsCopies > 1) findings.push(finding(GUARD, 'big-js', '.next/static', `big.js is in ${bigJsCopies} client files: it must be one copy, through core/money (R0.4)`));

  // Per page, first-load JavaScript (gzip).
  const routes = existsSync(join(next, 'app-path-routes-manifest.json')) ? Object.keys(JSON.parse(readFileSync(join(next, 'app-path-routes-manifest.json'), 'utf8'))).filter((k) => k.endsWith('/page')) : [];
  for (const key of routes.sort()) {
    const sizes = pageChunks(next, key).map((f) => (existsSync(join(next, f)) ? gzipSync(readFileSync(join(next, f)), { level: 9 }).length : 0));
    const total = sizes.reduce((a, b) => a + b, 0);
    const page = key.replace(/\/page$/, '') || '/';
    if (manifestOf(next, key).unresolved > 0) findings.push(finding(GUARD, 'manifest-unread', page, 'the page\'s client manifest joins paths in a way this guard does not read: its size would be counted short'));
    notes.push(`${page}  first-load JS ${(total / 1024).toFixed(1)} KB gzip in ${sizes.length} files (budget ${(budget / 1024).toFixed(0)} KB)`);
    if (total > budget) findings.push(finding(GUARD, 'budget', page, `first-load JavaScript is ${total} bytes gzip, over the budget of ${budget}`));
  }
  return { findings: sorted(findings), notes };
}

await runCli(import.meta.url, GUARD, check);
