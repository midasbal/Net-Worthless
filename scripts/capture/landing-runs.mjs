// Records the three mainnet transactions the landing page's proof chips state (the live runs of 2026-12-10 from the project's own
// test wallet: a close of five empty accounts, a burn and a sale), exactly as `getTransaction` returns them from Solana's public
// keyless mainnet RPC (PublicNode no longer keeps them). Three read-only requests. Run: node scripts/capture/landing-runs.mjs
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ORIGIN = 'https://api.mainnet-beta.solana.com';
const RUNS = {
  'run-close': 'u2Myj1b6UTCKU7gYpqHLWWKCEWq7uGu9MtGjZ8dC9tFjQM7jBkWk4b4YMnbLDqCziXH5M9jZu9zhsc7B4Z59rqA',
  'run-burn': '31x91vzzqQn2nkhdYMTKtCxTfWtcQYLDPoMp6N647nVPPTMrPntmodwHGHdwMMfe65qAjEdpk24iajxcvqMCEV75',
  'run-sale': '2Yq3fdc82XKtWpdbYLL8XX4rZruGCVNayyj3LButxhy7EcWpmWky4bXCeu48SfsADvx8sUMeYU5ouxgX53WJbdXe',
};

for (const [name, signature] of Object.entries(RUNS)) {
  const requestBody = { jsonrpc: '2.0', id: 1, method: 'getTransaction', params: [signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }] };
  const response = await fetch(ORIGIN, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(requestBody), signal: AbortSignal.timeout(30_000) });
  const body = await response.json();
  if (!body?.result) throw new Error(`${name}: no record (HTTP ${response.status})`);
  const fixture = {
    provenance: { upstream: 'solana-rpc', kind: 'recorded', origin: ORIGIN, method: 'POST', path: '/', query: {}, capturedAt: new Date().toISOString(), script: 'scripts/capture/landing-runs.mjs', requestBody, note: 'a transaction of the project’s own test wallet, public on chain' },
    response: { status: response.status, headers: { 'content-type': response.headers.get('content-type') ?? '' }, body },
  };
  writeFileSync(fileURLToPath(new URL(`../../test/fixtures/solana-rpc/${name}.json`, import.meta.url)), `${JSON.stringify(fixture, null, 1)}\n`);
  console.log(name, 'recorded; block time', new Date(body.result.blockTime * 1000).toISOString(), 'err', JSON.stringify(body.result.meta.err), 'fee', body.result.meta.fee);
}
