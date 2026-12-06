// Captures Jupiter fixtures (roadmap R0.2). Run: node --env-file=/root/long-tail/.env scripts/capture/jupiter.mjs
// Build only: nothing is signed or sent. The two keyless captures send no key at all.
import { capture, pickHeaders, responseBlock, spend } from '../lib/fixture-io.mjs';
import { redact } from '../lib/secrets.mjs';

const SCRIPT = 'scripts/capture/jupiter.mjs';
const ORIGIN = 'https://api.jup.ag';
const WSOL = 'So11111111111111111111111111111111111111112';
const MEW = 'MEW1gQWJ3nEXg2qgERiKu7FAFj79PHvQVREQUzScPP5';
const XORCA = 'xorcaYqbXUNz3474ubUMJAdu2xgPsew3rUCe5ughT3N';
const GOFX = 'GFX1ZjR2P15tmrSwow6FjyDYcEkoFb4p4gJCpLBjaxHD';
const HOLDER = '4mAeCBbUuRotXviibCCUQb6suij7fWoVv7sZvwvyG5XW'; // real public holder of MEW and xORCA
const KEY = process.env.JUPITER_API_KEY;
if (!KEY) throw new Error('JUPITER_API_KEY is not set');

async function get(path, query, useKey) {
  spend('jupiter');
  const url = `${ORIGIN}${path}?${new URLSearchParams(query)}`;
  try {
    const res = await fetch(url, { headers: useKey ? { 'x-api-key': KEY } : {}, signal: AbortSignal.timeout(60_000) });
    return responseBlock(res.status, pickHeaders(res.headers), redact(await res.text()));
  } catch (error) {
    throw new Error(redact(String(error?.message ?? error)));
  }
}

const jobs = [
  ['order-quote-only-success', '/swap/v2/order', { inputMint: MEW, outputMint: WSOL, amount: '385236332' }, false, 'keyless quote-only request (no taker): success, transaction is null'],
  ['order-quote-only-unroutable-400', '/swap/v2/order', { inputMint: GOFX, outputMint: WSOL, amount: '1000000' }, false, 'keyless quote-only request for a token Jupiter cannot quote: HTTP 400 "Failed to get quotes"'],
  ['order-with-taker', '/swap/v2/order', { inputMint: MEW, outputMint: WSOL, amount: '385236332', taker: HOLDER }, true, 'order with a taker: assembled, unsigned transaction (about $1 of MEW to SOL); never signed or sent'],
  ['build-xorca-sale', '/swap/v2/build', { inputMint: XORCA, outputMint: WSOL, amount: '528906', taker: HOLDER }, true, 'build for about $1 of xORCA to SOL by a real public holder: instructions and lookup tables; never signed or sent'],
];

for (const [name, path, query, useKey, note] of jobs) {
  const response = await get(path, query, useKey);
  const result = capture('jupiter', name, { origin: ORIGIN, method: 'GET', path, query, script: SCRIPT, note, response });
  console.log(`${name}: HTTP ${response.status}, ${result.bytes} bytes`);
}
