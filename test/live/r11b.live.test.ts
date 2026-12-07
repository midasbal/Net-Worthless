// R1.1 follow-up live check (test:live): the amount the reader shows against the RPC's own `uiAmountString`, for every account of
// the Token-2022 wallet and for one real NVDAx account, and which CPI Guard, permanent-delegate and pausable mints are met. At most
// 10 Helius calls. Needs HELIUS_API_KEY (read by name). Notes (no key, no URL) go to .raw-capture/r11b-notes.txt.
import { appendFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { readWallet, type RpcCall } from '@client/account-reader';
import { PROGRAM_IDS } from '@core/constants';
import type { TokenAccount } from '@core/domain';
import { classifyTokenAccount, type RawChainAccount } from '@core/wallet-reading';
import { decodeMintData, decodeTokenAccountData } from '@core/solana';
import { createDirectFetch } from '@server/transport';

import { spend } from '../../scripts/lib/fixture-io.mjs';

const NOTES = new URL('../../.raw-capture/r11b-notes.txt', import.meta.url);
const note = (line: string) => appendFileSync(NOTES, `${line}\n`);

const WALLET = '358bvNCFoax3gMbtRT9R838VG3mKcBfrC98ZNrpZWpZJ';
const NVDA_ACCOUNT = 'AKmhe4P6VLiBpLYBE6QKG8Pt6h1Rb9R168dquJLT1BS';

interface Wire {
  readonly owner: string;
  readonly lamports: number;
  readonly data: [string, string];
}
interface Parsed {
  readonly data: { readonly parsed: { readonly info: { readonly tokenAmount: { readonly amount: string; readonly uiAmountString: string } } } };
}

async function helius<T>(method: string, params: unknown[]): Promise<T> {
  spend('helius:r11b');
  const response = await createDirectFetch({ maxBytes: 8_000_000 })(`https://mainnet.helius-rpc.com/?api-key=${process.env['HELIUS_API_KEY'] ?? ''}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const body = (await response.json()) as { result?: T };
  if (body.result === undefined) throw new Error(`${method} answered without a result (status ${response.status})`);
  return body.result;
}

const toChain = (a: Wire): RawChainAccount => ({ owner: a.owner, lamports: BigInt(a.lamports), data: Uint8Array.from(Buffer.from(a.data[0], 'base64')) });
const wire = (a: Wire) => ({ owner: a.owner, lamports: String(a.lamports), data: a.data });

/** The reader's own two methods, sent straight to Helius (the route in between is covered by the R1.1 live run). */
const rpc: RpcCall = async (body) => {
  if (body['method'] === 'getMultipleAccounts') {
    const result = await helius<{ value: (Wire | null)[] }>('getMultipleAccounts', [body['addresses'], { encoding: 'base64', commitment: 'confirmed' }]);
    return { value: result.value.map((a) => (a === null ? null : wire(a))) };
  }
  const programId = body['program'] === 'token' ? PROGRAM_IDS.token : PROGRAM_IDS.token2022;
  const result = await helius<{ context: { slot: number }; value: { accounts: { pubkey: string; account: Wire }[]; paginationKey: string | null } }>('getTokenAccountsByOwnerV2', [body['owner'], { programId }, { encoding: 'base64', commitment: 'confirmed', limit: 1000, withContext: true }]);
  return { context: result.context, value: { accounts: result.value.accounts.map((e) => ({ pubkey: e.pubkey, account: wire(e.account) })), paginationKey: result.value.paginationKey } };
};

const describeMint = (a: TokenAccount) => {
  const pausable = a.mintExtensions.find((e) => e.kind === 'pausable');
  const found = [...a.flags.map((f) => (f.kind === 'permanent-delegate' ? `permanent-delegate ${f.delegate}` : f.kind)), ...(pausable?.kind === 'pausable' ? [`pausable paused=${pausable.paused}`] : [])];
  return found.length === 0 ? '' : `mint ${a.mint}: ${found.join('; ')}`;
};

describe('R1.1 follow-up live: shown amounts against the RPC', { timeout: 120_000 }, () => {
  it('the Token-2022 wallet: every account shows exactly the RPC string', async () => {
    const reading = await readWallet(WALLET, { rpc, clock: { now: () => Date.now() } });
    const expected = new Map<string, { amount: string; shown: string }>();
    for (const programId of [PROGRAM_IDS.token, PROGRAM_IDS.token2022]) {
      const result = await helius<{ value: { pubkey: string; account: Parsed }[] }>('getTokenAccountsByOwner', [WALLET, { programId }, { encoding: 'jsonParsed', commitment: 'confirmed' }]);
      for (const e of result.value) expected.set(e.pubkey, { amount: e.account.data.parsed.info.tokenAmount.amount, shown: e.account.data.parsed.info.tokenAmount.uiAmountString });
    }
    const rows = reading.accounts.map((a) => ({ address: a.address as string, basis: a.display?.basis, ours: a.display?.value.toFixed(), rpc: expected.get(a.address)?.shown, raw: a.amount?.toString() === expected.get(a.address)?.amount }));
    note(`wallet ${WALLET}: ${rows.length} accounts, equal ${rows.filter((r) => r.ours === r.rpc).length}, bases ${JSON.stringify(rows.reduce<Record<string, number>>((n, r) => ({ ...n, [r.basis ?? 'none']: (n[r.basis ?? 'none'] ?? 0) + 1 }), {}))}, conditions ${JSON.stringify(reading.counts.byCondition)}, notices ${reading.notices.length}`);
    for (const r of rows) if (r.basis !== 'raw' || r.ours !== r.rpc) note(`  ${r.address} ${r.basis}: ours ${r.ours} rpc ${r.rpc} raw-equal ${r.raw}`);
    for (const line of new Set(reading.accounts.map(describeMint))) if (line !== '') note(`  ${line}`);
    expect(rows.filter((r) => r.ours !== r.rpc)).toEqual([]);
  });

  it('the NVDAx account shows exactly the RPC string', async () => {
    const parsed = await helius<{ value: Parsed }>('getAccountInfo', [NVDA_ACCOUNT, { encoding: 'jsonParsed', commitment: 'confirmed' }]);
    const first = await helius<{ value: Wire }>('getAccountInfo', [NVDA_ACCOUNT, { encoding: 'base64', commitment: 'confirmed' }]);
    const decoded = decodeTokenAccountData(toChain(first.value).data, 'token-2022');
    if (!decoded.ok) throw new Error('account did not decode');
    const mintAccount = await helius<{ value: Wire }>('getAccountInfo', [decoded.value.mint, { encoding: 'base64', commitment: 'confirmed' }]);
    const mintData = decodeMintData(toChain(mintAccount.value).data, 'token-2022');
    if (!mintData.ok) throw new Error('mint did not decode');
    const account = classifyTokenAccount({ pubkey: NVDA_ACCOUNT, program: 'token-2022', chain: toChain(first.value), wallet: decoded.value.owner, mintRead: () => ({ ok: true, mint: mintData.value }), nowMs: Date.now() });
    const rpcShown = parsed.value.data.parsed.info.tokenAmount.uiAmountString;
    note(`NVDAx ${NVDA_ACCOUNT}: raw ${account.amount} basis ${account.display?.basis} ours ${account.display?.value.toFixed()} rpc ${rpcShown} condition ${account.condition.kind}`);
    note(`  ${describeMint(account)}`);
    expect(account.display?.value.toFixed()).toBe(rpcShown);
  });
});
