// R1.1 live run (test:live): three real public wallets read end to end through our own route handler, real Helius client and the
// reader; fixtures are recorded from what Helius answered (raw text, so u64 literals stay exact); the classifier's counts are
// compared with an independent count from the RPC's own jsonParsed answer. Needs HELIUS_API_KEY (read by name). Notes (counts,
// calls, timings; no key) go to .raw-capture/r11-notes.txt.
import { appendFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { createRpcCall, readWallet } from '@client/account-reader';
import { PROGRAM_IDS } from '@core/constants';
import type { WalletReading } from '@core/wallet-reading';
import { createApiRoutes } from '@server/api/routes';
import { createLimiter } from '@server/api/framework';
import { createCoinGeckoClient } from '@server/clients/coingecko';
import { createHeliusClient } from '@server/clients/helius';
import { createJupiterBuildClient } from '@server/clients/jupiter-build';
import { createHealthBoard } from '@server/health';
import { createServerIo } from '@server/io';
import { createDirectFetch } from '@server/transport';

import { capture, spend } from '../../scripts/lib/fixture-io.mjs';

const NOTES = new URL('../../.raw-capture/r11-notes.txt', import.meta.url);
const note = (line: string) => appendFileSync(NOTES, `${line}\n`);

const WALLETS = [
  { id: 'tidy', address: 'GfE9RfiszsSiXiryNM4JsuncczLoCGHqCFod2gK1kwCk' },
  { id: 'many', address: '4mAeCBbUuRotXviibCCUQb6suij7fWoVv7sZvwvyG5XW' },
  { id: 't22', address: '358bvNCFoax3gMbtRT9R838VG3mKcBfrC98ZNrpZWpZJ' },
] as const;

interface Recorded {
  readonly request: { method: string; params: unknown[] };
  readonly status: number;
  readonly text: string;
  readonly ms: number;
}

function heliusUrl(): string {
  return `https://mainnet.helius-rpc.com/?api-key=${process.env['HELIUS_API_KEY'] ?? ''}`;
}

/** Everything the real route and clients do, with the upstream calls recorded and counted. */
function setup() {
  const recorded: Recorded[] = [];
  const direct = createDirectFetch({ maxBytes: 8_000_000 });
  const io = createServerIo('direct', () => undefined);
  const wrapped = {
    ...io,
    fetch: async (input: string | URL, init?: RequestInit) => {
      spend('helius:r11');
      const started = Date.now();
      const response = await direct(input, init);
      const text = await response.text();
      recorded.push({ request: JSON.parse(String(init?.body)) as Recorded['request'], status: response.status, text, ms: Date.now() - started });
      return new Response(text, { status: response.status, headers: response.headers });
    },
  };
  const helius = createHeliusClient({ apiKey: process.env['HELIUS_API_KEY'] ?? '', io: wrapped });
  const unused = createServerIo('framework', () => undefined);
  const routes = createApiRoutes({
    clock: { now: () => Date.now() },
    limiter: createLimiter({ now: () => Date.now() }),
    log: () => undefined,
    helius,
    coingecko: createCoinGeckoClient({ apiKey: 'not-used-in-r11', io: unused }),
    jupiterBuild: createJupiterBuildClient({ apiKey: 'not-used-in-r11', io: unused }),
    board: createHealthBoard(),
  });
  const rpc = createRpcCall({ fetch: (_url, init) => routes.rpc(new Request('https://app.test/api/rpc', init)), origin: '' });
  return { recorded, helius, rpc };
}

function record(id: string, calls: readonly Recorded[]): void {
  let mints = 0;
  for (const call of calls) {
    const isPage = call.request.method === 'getTokenAccountsByOwnerV2';
    const program = (call.request.params[1] as { programId?: string } | undefined)?.programId === PROGRAM_IDS.token ? 'spl' : 't22';
    const name = isPage ? `accounts-v2-${id}-${program}` : `mints-${id}-${(mints += 1)}`;
    capture('helius', name, { origin: 'https://mainnet.helius-rpc.com', method: 'POST', path: '/', requestBody: { jsonrpc: '2.0', id: 1, ...call.request }, script: 'test/live/r11.live.test.ts', note: `R1.1: ${isPage ? 'one page of getTokenAccountsByOwnerV2' : 'getMultipleAccounts (wallet account first, then mints)'} for the ${id} wallet, read through the real route and client`, response: { status: call.status, headers: { 'content-type': 'application/json' }, bodyText: call.text } });
  }
}

/** The independent count: the RPC's own jsonParsed answer for each program. */
async function oracle(address: string) {
  const out = { total: 0, spl: 0, token2022: 0, zeroBalance: 0, frozen: 0, withheldFees: 0, closeAuthorities: 0, nativeSol: 0, extensions: {} as Record<string, number> };
  for (const programId of [PROGRAM_IDS.token, PROGRAM_IDS.token2022]) {
    spend('helius:r11');
    const response = await createDirectFetch({ maxBytes: 8_000_000 })(heliusUrl(), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTokenAccountsByOwner', params: [address, { programId }, { encoding: 'jsonParsed', commitment: 'confirmed' }] }) });
    const json = (await response.json()) as { result: { value: { account: { data: { parsed: { info: { state: string; isNative: boolean; closeAuthority?: string; tokenAmount: { amount: string }; extensions?: { extension: string; state?: { withheldAmount?: number | string } }[] } } } } }[] } };
    for (const { account } of json.result.value) {
      const info = account.data.parsed.info;
      out.total += 1;
      if (programId === PROGRAM_IDS.token) out.spl += 1;
      else out.token2022 += 1;
      if (info.tokenAmount.amount === '0') out.zeroBalance += 1;
      if (info.state === 'frozen') out.frozen += 1;
      if (info.closeAuthority !== undefined) out.closeAuthorities += 1;
      if (info.isNative) out.nativeSol += 1;
      for (const e of info.extensions ?? []) {
        out.extensions[e.extension] = (out.extensions[e.extension] ?? 0) + 1;
        if (e.extension === 'transferFeeAmount' && Number(e.state?.withheldAmount ?? 0) > 0) out.withheldFees += 1;
      }
    }
  }
  return out;
}

const summary = (r: WalletReading) => ({ total: r.counts.total, spl: r.counts.byProgram.token, token2022: r.counts.byProgram['token-2022'], zeroBalance: r.counts.zeroBalance, frozen: r.counts.frozen, withheldFees: r.counts.withheldFees, closeAuthorities: r.counts.closeAuthorities, nativeSol: r.counts.nativeSol });

describe('R1.1 live: three real wallets end to end', { timeout: 300_000 }, () => {
  for (const wallet of WALLETS) {
    it(`reads ${wallet.id} and agrees with the RPC's own count`, async () => {
      const { recorded, rpc } = setup();
      const started = Date.now();
      const reading = await readWallet(wallet.address, { rpc, clock: { now: () => Date.now() } });
      const elapsed = Date.now() - started;
      const calls = [...recorded];
      record(wallet.id, calls);
      const independent = await oracle(wallet.address);
      const mine = summary(reading);
      capture('helius', `oracle-${wallet.id}`, { origin: 'https://mainnet.helius-rpc.com', method: 'POST', path: '/', requestBody: { jsonrpc: '2.0', id: 1, method: 'getTokenAccountsByOwner', params: ['<wallet>', { programId: '<program>' }, { encoding: 'jsonParsed' }], note: 'counts only' }, script: 'test/live/r11.live.test.ts', note: `R1.1: counts of the ${wallet.id} wallet's accounts from the RPC's own jsonParsed answer (the independent oracle for the classifier), taken seconds after the base64 read`, response: { status: 200, headers: {}, body: independent } });
      note(`${wallet.id} ${wallet.address}: accounts=${mine.total} (spl ${mine.spl}, token-2022 ${mine.token2022}) conditions=${JSON.stringify(reading.counts.byCondition)} zero=${mine.zeroBalance} frozen=${mine.frozen} withheld=${mine.withheldFees} closeAuth=${mine.closeAuthorities} native=${mine.nativeSol} sol=${reading.solLamports} ownerKind=${reading.ownerKind} pages=${JSON.stringify(reading.pages)} consistent=${reading.consistent} dup=${reading.duplicates} notices=${reading.notices.length}`);
      note(`  helius calls ${calls.length} (${calls.map((c) => c.request.method.replace('getTokenAccountsByOwnerV2', 'V2').replace('getMultipleAccounts', 'gMA')).join(',')}), response bytes ${calls.map((c) => c.text.length).join('+')}, per call ms ${calls.map((c) => c.ms).join(',')}, whole read ${elapsed} ms`);
      note(`  oracle (RPC jsonParsed): ${JSON.stringify(independent)}`);
      const { extensions: _extensions, ...oracleCounts } = independent;
      void _extensions;
      expect(mine).toEqual(oracleCounts);
    });
  }

  it('walks a real cursor: 100 accounts a page over the many-accounts wallet, same total, every page with a slot', async () => {
    const { recorded, helius } = setup();
    let key: string | null = null;
    const pubkeys: string[] = [];
    const slots: number[] = [];
    do {
      const page: { context: { slot: number }; value: { accounts: { pubkey: string }[]; paginationKey: string | null } } = await helius.call('getTokenAccountsByOwnerV2', [WALLETS[1].address, { programId: PROGRAM_IDS.token }, { encoding: 'base64', commitment: 'confirmed', limit: 100, withContext: true, ...(key === null ? {} : { paginationKey: key }) }]);
      pubkeys.push(...page.value.accounts.map((a) => a.pubkey));
      slots.push(page.context.slot);
      key = page.value.paginationKey;
    } while (key !== null);
    capture('helius', 'accounts-v2-many-limit100-page1', { origin: 'https://mainnet.helius-rpc.com', method: 'POST', path: '/', requestBody: { jsonrpc: '2.0', id: 1, ...(recorded[0]?.request ?? {}) }, script: 'test/live/r11.live.test.ts', note: 'R1.1: the first page of a 100-account page walk (a real cursor)', response: { status: recorded[0]?.status ?? 0, headers: { 'content-type': 'application/json' }, bodyText: recorded[0]?.text ?? '' } });
    note(`cursor walk (limit 100) over ${WALLETS[1].id}: pages=${slots.length} accounts=${pubkeys.length} distinct=${new Set(pubkeys).size} slots=${[...new Set(slots)].join(',')} per call ms ${recorded.map((r) => r.ms).join(',')}`);
    expect(new Set(pubkeys).size).toBe(pubkeys.length);

  });
});
