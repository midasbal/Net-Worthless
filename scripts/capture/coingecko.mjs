// Captures CoinGecko fixtures (roadmap R0.2). Run: node --env-file=/root/long-tail/.env scripts/capture/coingecko.mjs
// Inputs (mints and pools) come from the research probe /root/long-tail/ideation/probes/e1_raw.json.
// One request uses an obviously fake key string to record the authentication-failure body; it is never stored.
import { readFileSync } from 'node:fs';

import { capture, pickHeaders, responseBlock, spend } from '../lib/fixture-io.mjs';
import { redact } from '../lib/secrets.mjs';

const SCRIPT = 'scripts/capture/coingecko.mjs';
const ORIGIN = 'https://pro-api.coingecko.com';
const BASE = '/api/v3';
const KEY = process.env.COINGECKO_API_KEY;
if (!KEY) throw new Error('COINGECKO_API_KEY is not set');
const FAKE_KEY = 'invalid-key-for-fixture-capture';

const research = JSON.parse(readFileSync('/root/long-tail/ideation/probes/e1_raw.json', 'utf8')).tokens;
const bySym = (sym) => research.find((t) => t.sym === sym);
const poolOf = (token, prefix) => token.pools.find((p) => p.address.startsWith(prefix));
const gofx = bySym('GOFX'), ust = bySym('UST'), rtx = bySym('RTX');
const bbh = research.find((t) => t.mint.startsWith('BBHxdV'));
const unlisted = research.find((t) => t.group === 'extra-unpriced');
if (!gofx || !ust || !rtx || !bbh || !unlisted) throw new Error('research probe is missing an expected token');
const mints = [gofx.mint, ust.mint, rtx.mint, bbh.mint];

async function get(path, query, key = KEY) {
  spend('coingecko');
  const url = `${ORIGIN}${BASE}${path}?${new URLSearchParams(query)}`;
  try {
    const res = await fetch(url, { headers: { 'x-cg-pro-api-key': key, accept: 'application/json' }, signal: AbortSignal.timeout(60_000) });
    return responseBlock(res.status, pickHeaders(res.headers), redact(await res.text()));
  } catch (error) {
    throw new Error(redact(String(error?.message ?? error)));
  }
}
const save = (name, path, query, response, note) => {
  const result = capture('coingecko', name, { origin: ORIGIN, method: 'GET', path: `${BASE}${path}`, query, script: SCRIPT, note, response });
  console.log(`${name}: HTTP ${response.status}, ${result.bytes} bytes`);
};

const multiPath = `/onchain/networks/solana/tokens/multi/${mints.join(',')}`;
save('tokens-multi-top-pools', multiPath, { include: 'top_pools' }, await get(multiPath, { include: 'top_pools' }), 'tokens/multi with top pools for four tokens (GOFX, UST, RTX and the $21,019 phantom-value token)');

const pricePath = `/onchain/simple/networks/solana/token_price/${mints.join(',')}`;
const priceQuery = { include_inactive_source: 'true', include_total_reserve_in_usd: 'true' };
save('token-price-inactive-source', pricePath, priceQuery, await get(pricePath, priceQuery), 'onchain token_price with include_inactive_source: carries last_trade_timestamp of the price-source pool');

const infoPath = `/onchain/networks/solana/tokens/${gofx.mint}/info`;
save('token-info-gofx', infoPath, {}, await get(infoPath, {}), 'token info (GT score, authorities, holders) for GOFX');

const poolsPath = `/onchain/networks/solana/tokens/${ust.mint}/pools`;
const poolsQuery = { page: '1', sort: 'h24_volume_usd_liquidity_desc' };
save('token-pools-ust-page1', poolsPath, poolsQuery, await get(poolsPath, poolsQuery), 'pools list for UST, first page (a full page of 20: more than 6 pools)');

const unknownPath = `/onchain/networks/solana/tokens/${unlisted.mint}/pools`;
save('token-pools-unknown-404', unknownPath, { page: '1' }, await get(unknownPath, { page: '1' }), 'pools list for a token CoinGecko does not know: HTTP 404');

const invalidPath = `/onchain/networks/solana/tokens/${gofx.mint}/info`;
const invalid = await get(invalidPath, {}, FAKE_KEY);
save('error-401-invalid-key-fake', invalidPath, {}, invalid, 'the request carried an obviously fake placeholder key; records the authentication-failure body for the circuit breaker (SPEC 11)');

// OHLCV day pages to pool creation, F2 algorithm: inclusive before_timestamp, stop at creation + 1 day, at most 8 pages per pool.
for (const [label, token, prefix] of [['gofx', gofx, 'Cst4B'], ['ust', ust, '9F3J6'], ['rtx', rtx, 'GRmfL']]) {
  const pool = poolOf(token, prefix);
  if (!pool) throw new Error(`pool ${prefix} not found for ${label}`);
  const createdSec = Math.floor(Date.parse(pool.created) / 1000);
  const path = `/onchain/networks/solana/pools/${pool.address}/ohlcv/day`;
  let before;
  for (let page = 0; page < 8; page++) {
    const query = { aggregate: '1', limit: '1000', currency: 'usd', token: token.mint, ...(before ? { before_timestamp: String(before) } : {}) };
    const response = await get(path, query);
    const list = response.body?.data?.attributes?.ohlcv_list ?? [];
    save(`ohlcv-day-${label}-page${page}`, path, query, response, `daily candles, page ${page}; pool created ${pool.created.slice(0, 10)}`);
    if (list.length === 0) break;
    const oldest = Math.min(...list.map((c) => c[0]));
    if (oldest <= createdSec + 86_400) break;
    before = oldest;
  }
}
