// Captures Helius fixtures (roadmap R0.2). Run: node --env-file=/root/long-tail/.env scripts/capture/helius.mjs
// The key sits in the URL query string, so the URL is built here, used once, and never stored or printed.
import { capture, pickHeaders, responseBlock, spend } from '../lib/fixture-io.mjs';
import { redact } from '../lib/secrets.mjs';

const SCRIPT = 'scripts/capture/helius.mjs';
const ORIGIN = 'https://mainnet.helius-rpc.com';
const SPL = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
const SPAM_WALLET = '4mAeCBbUuRotXviibCCUQb6suij7fWoVv7sZvwvyG5XW';
const TIDY_WALLET = process.argv[2]; // full address of the tidy research wallet, passed by the caller
const SWAP_SIGNATURE = process.argv[3]; // a recent swap signature of a public wallet, passed by the caller
const KEY = process.env.HELIUS_API_KEY;
if (!KEY) throw new Error('HELIUS_API_KEY is not set');

async function rpc(method, params) {
  spend('helius');
  const body = { jsonrpc: '2.0', id: 1, method, params };
  try {
    const res = await fetch(`${ORIGIN}/?api-key=${KEY}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
    const text = await res.text();
    return { body, response: responseBlock(res.status, pickHeaders(res.headers), redact(text)) };
  } catch (error) {
    throw new Error(redact(String(error?.message ?? error)));
  }
}

const jobs = [
  ['accounts-spam-heavy-spl', 'getTokenAccountsByOwner', [SPAM_WALLET, { programId: SPL }, { encoding: 'jsonParsed' }]],
  ['accounts-spam-heavy-token2022', 'getTokenAccountsByOwner', [SPAM_WALLET, { programId: TOKEN_2022 }, { encoding: 'jsonParsed' }]],
  ['accounts-tidy-spl', 'getTokenAccountsByOwner', [TIDY_WALLET, { programId: SPL }, { encoding: 'jsonParsed' }]],
  ['accounts-tidy-token2022', 'getTokenAccountsByOwner', [TIDY_WALLET, { programId: TOKEN_2022 }, { encoding: 'jsonParsed' }]],
  ['transaction-swap', 'getTransaction', [SWAP_SIGNATURE, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }]],
];

for (const [name, method, params] of jobs) {
  const { body, response } = await rpc(method, params);
  const result = capture('helius', name, { origin: ORIGIN, method: 'POST', path: '/', requestBody: body, script: SCRIPT, response });
  console.log(`${name}: HTTP ${response.status}, ${result.bytes} bytes`);
}
