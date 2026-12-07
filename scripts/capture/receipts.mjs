// Captures the `getTransaction` fixtures of the receipt tests (roadmap R1.8): public mainnet transactions, asked for with exactly
// the parameters our route sends. Run: node --env-file=/root/long-tail/.env scripts/capture/receipts.mjs name=signature ...
// The key sits in the URL query string, so the URL is built here, used once, and never stored or printed.
import { capture, pickHeaders, responseBlock, spend } from '../lib/fixture-io.mjs';
import { redact } from '../lib/secrets.mjs';

const ORIGIN = 'https://mainnet.helius-rpc.com';
const KEY = process.env.HELIUS_API_KEY;
if (!KEY) throw new Error('HELIUS_API_KEY is not set');

for (const argument of process.argv.slice(2)) {
  const [name, signature] = argument.split('=');
  const body = { jsonrpc: '2.0', id: 1, method: 'getTransaction', params: [signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }] };
  spend('helius:r18');
  let response;
  try {
    const res = await fetch(`${ORIGIN}/?api-key=${KEY}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
    response = responseBlock(res.status, pickHeaders(res.headers), redact(await res.text()));
  } catch (error) {
    throw new Error(redact(String(error?.message ?? error)));
  }
  const result = capture('helius', name, { origin: ORIGIN, method: 'POST', path: '/', requestBody: body, script: 'scripts/capture/receipts.mjs', response });
  console.log(`${name}: HTTP ${response.status}, ${result.bytes} bytes`);
}
