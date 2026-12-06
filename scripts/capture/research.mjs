// Promotes raw research samples and the ideation-side captures into fixtures (no network). Run: node scripts/capture/research.mjs
// Only samples that are genuinely raw responses are reused; everything goes through the same raw buffer and secret scan.
import { readFileSync } from 'node:fs';

import { buildFixture, pickHeaders, promote, writeRaw } from '../lib/fixture-io.mjs';

const RECON = '/root/long-tail/recon/samples';
const PROBES = '/root/long-tail/ideation/probes';
const read = (path) => JSON.parse(readFileSync(path, 'utf8'));

function fromRecon(file, name, note) {
  const sample = read(`${RECON}/${file}`);
  const url = new URL(sample.request.url, 'https://placeholder.invalid');
  const response = { status: sample.status, headers: pickHeaders(Object.entries(sample.response_headers ?? {})), body: sample.body };
  const fixture = buildFixture({
    upstream: 'coingecko', origin: new URL(sample.request.base).origin, method: sample.request.method,
    path: `${new URL(sample.request.base).pathname}${url.pathname}`, query: Object.fromEntries(url.searchParams),
    script: `research survey: recon/samples/${file} (reused, raw)`, capturedAt: sample.request.requested_at, note, response,
  });
  writeRaw('coingecko', name, fixture);
  return promote('coingecko', name);
}

const jobs = [
  fromRecon('mc_sol_5m.json', 'error-401-plan-restriction-10005', 'plan restriction returned as HTTP 401 with error_code 10005 (interval=5m is Enterprise-only)'),
  fromRecon('top_holders_over_cap.json', 'error-401-validation-holders-cap', 'a validation error returned as HTTP 401 (holders=50 exceeds the Solana cap of 40)'),
  fromRecon('wallet_pnl_per_page500.json', 'error-400-validation-per-page', 'a validation error returned as HTTP 400 with error_code 400 (documented code is 10014)'),
];

// The missing-key body was saved as exact text without headers by an earlier keyless probe: reused with that limitation stated.
const keyless = read(`${PROBES}/d6_keyless.json`)[0];
writeRaw('coingecko', 'error-401-missing-key', buildFixture({
  upstream: 'coingecko', origin: 'https://api.coingecko.com', method: 'GET', path: '/api/v3/onchain/simple/networks/solana/token_price/So11111111111111111111111111111111111111112', query: {},
  script: 'research survey: ideation/probes/d6_keyless.json (reused; headers were not recorded)', capturedAt: JSON.parse(keyless.body).status.timestamp,
  note: 'request sent with no key at all: HTTP 401, error_code 401, "Requests without API key are not allowed for this endpoint"', response: { status: keyless.status, headers: {}, bodyText: keyless.body },
}));
jobs.push(promote('coingecko', 'error-401-missing-key'));

for (const name of ['sim-success-close-empty-spl', 'sim-error-17-frozen-burn-close', 'sim-error-35-withheld-fee-close']) {
  writeRaw('helius', name, read(`${PROBES}/r02_${name}.json`));
  jobs.push(promote('helius', name));
}
console.log(`promoted ${jobs.length} fixtures, ${jobs.reduce((n, j) => n + j.bytes, 0)} bytes`);
