// R1.3 live verification (test:live): harvest, then close, on the two withheld-fee accounts of a real wallet, simulated through our
// own /api/rpc route and Helius client. Transactions come from the product's closeTransaction and are judged by verifyClosePlan;
// nothing is signed or sent. The burn approval is a stand-in for the burn gate (R3.4). The pre-state and the two successful
// simulations are saved as fixtures. Needs HELIUS_API_KEY (read by name). Notes (no key, no URL) go to .raw-capture/r13-notes.txt.
//   node --env-file=/root/long-tail/.env ./node_modules/vitest/vitest.mjs run --config vitest.live.config.mts r13
import { appendFileSync } from 'node:fs';

import { beforeAll, describe, expect, it } from 'vitest';

import { createRpcCall } from '@client/account-reader';
import { analyzeAccount } from '@core/closability';
import { closeTransaction, type CloseTransaction } from '@core/close-transaction';
import { BATCH, PROGRAM_IDS } from '@core/constants';
import type { TokenAccount } from '@core/domain';
import { createGateApproved } from '@core/gate/factory';

import { consent, NO_TYPING } from '../support/consent';
import { accountStateFromRaw, assembleV0, base58Of32Bytes, burnChecked, clientTerms, closeAccount, decodeMintData, decodeTransaction, fromBase64, harvestWithheldTokensToMint, verifyClosePlan, type InstructionSpec, type StateMap } from '@core/solana';
import { classifyTokenAccount } from '@core/wallet-reading';
import { createLimiter } from '@server/api/framework';
import { createApiRoutes } from '@server/api/routes';
import { createCoinGeckoClient } from '@server/clients/coingecko';
import { createHeliusClient } from '@server/clients/helius';
import { createJupiterBuildClient } from '@server/clients/jupiter-build';
import { createHealthBoard } from '@server/health';
import { createServerIo } from '@server/io';

import { capture, spend } from '../../scripts/lib/fixture-io.mjs';
import { BLOCKHASH, USER } from '../support/solana';

const SCRIPT = 'test/live/r13.live.test.ts';
const NOTES = new URL('../../.raw-capture/r13-notes.txt', import.meta.url);
const note = (line: string) => appendFileSync(NOTES, `${line}\n`);

const EMPTY = 'EFMMqv87LykaCF37cAdiSnLcroMfJZAJ4at3Smg1qn84';
const FUNDED = '9fCbaX96No6P54Kk8qcEMmtni48TpbXUb43eSxV5UWHT';
const NO_FEE_MINT = 'susdabGDNbhrnCa6ncrYo81u4s9GM8ecK2UwMyZiq4X'; // a Token-2022 mint without a transfer fee
const NO_MINT = '1nc1nerator11111111111111111111111111111111'; // an address that holds no mint

let last: { request: unknown; status: number; text: string } | undefined;
const io = createServerIo('direct', () => undefined);
const recording = {
  ...io,
  fetch: async (input: string | URL, init?: RequestInit) => {
    spend('helius:r13');
    const response = await io.fetch(input, init);
    const text = await response.text();
    last = { request: JSON.parse(String(init?.body)), status: response.status, text };
    return new Response(text, { status: response.status, headers: response.headers });
  },
};
const clock = { now: () => Date.now() };
const unused = createServerIo('framework', () => undefined);
const routes = createApiRoutes({
  clock,
  limiter: createLimiter(clock),
  log: () => undefined,
  helius: createHeliusClient({ apiKey: process.env['HELIUS_API_KEY'] ?? '', io: recording }),
  coingecko: createCoinGeckoClient({ apiKey: 'not-used-in-r13', io: unused }),
  jupiterBuild: createJupiterBuildClient({ apiKey: 'not-used-in-r13', io: unused }),
  board: createHealthBoard(),
});
const rpc = createRpcCall({ fetch: (_url, init) => routes.rpc(new Request('https://app.test/api/rpc', init)), origin: '' });

const keep = (name: string, what: string) => {
  if (!last) throw new Error('nothing recorded');
  capture('helius', name, { origin: 'https://mainnet.helius-rpc.com', method: 'POST', path: '/', requestBody: last.request, script: SCRIPT, note: what, response: { status: last.status, headers: { 'content-type': 'application/json' }, bodyText: last.text } });
};

interface Wire {
  readonly owner: string;
  readonly lamports: string;
  readonly data: [string, string];
}
interface Simulated {
  readonly err: unknown;
  readonly logs: readonly string[];
  readonly unitsConsumed?: number;
  readonly accounts?: readonly (Wire | null)[] | null;
}

async function simulate(instructions: readonly InstructionSpec[], accounts: readonly string[] = []) {
  const assembled = assembleV0({ feePayer: USER, blockhash: BLOCKHASH, lastValidBlockHeight: 1n, instructions });
  expect(assembled.size).toBeLessThanOrEqual(BATCH.planningLimitBytes);
  const result = (await rpc({ method: 'simulateTransaction', transaction: assembled.base64, accounts })) as { value: Simulated };
  return { ...result.value, assembled };
}

const stateMap = (addresses: readonly string[], rows: readonly (Wire | null)[]): StateMap =>
  new Map(addresses.map((address, i) => {
    const row = rows[i];
    return [address, row ? accountStateFromRaw({ address, lamports: BigInt(row.lamports), owner: row.owner, data: fromBase64(row.data[0]), decodeAddress: base58Of32Bytes }) : null];
  }));

function feeConfigOf(row: Wire | null | undefined) {
  if (!row) throw new Error('no mint');
  const mint = decodeMintData(fromBase64(row.data[0]), 'token-2022');
  if (!mint.ok) throw new Error('mint did not decode');
  const config = mint.value.extensions.find((e) => e.kind === 'transferFeeConfig');
  if (config?.kind !== 'transferFeeConfig') throw new Error('no fee config');
  return { mint: mint.value, config };
}
const withheldOf = (a: TokenAccount): bigint => a.accountExtensions.reduce((n, e) => (e.kind === 'transferFeeAmount' ? n + e.withheldAmount : n), 0n);
/** The compute units each top-level instruction used, from the logs. */
const unitsPerInstruction = (logs: readonly string[]) => logs.flatMap((l) => /consumed (\d+) of/.exec(l)?.[1] ?? []).join(',');

let empty: TokenAccount;
let funded: TokenAccount;
const pre = new Map<string, Wire | null>();

describe('R1.3 live: harvest, then close, on the withheld-fee accounts', { timeout: 120_000 }, () => {
  beforeAll(async () => {
    const accounts = [USER, EMPTY, FUNDED];
    const first = (await rpc({ method: 'getMultipleAccounts', addresses: accounts })) as { value: (Wire | null)[] };
    accounts.forEach((a, i) => pre.set(a, first.value[i] ?? null));
    const mintOf = (a: string) => base58Of32Bytes(fromBase64((pre.get(a) as Wire).data[0]).subarray(0, 32));
    const addresses = [...accounts, mintOf(EMPTY), mintOf(FUNDED)];
    const all = (await rpc({ method: 'getMultipleAccounts', addresses })) as { value: (Wire | null)[] };
    addresses.forEach((a, i) => pre.set(a, all.value[i] ?? null));
    keep('r13-pre-state', 'R1.3: the wallet, its empty and its funded withheld-fee account and their two mints, before the simulations');
    const read = (address: string) => {
      const row = pre.get(address) as Wire;
      return classifyTokenAccount({ pubkey: address, program: 'token-2022', chain: { owner: row.owner, lamports: BigInt(row.lamports), data: fromBase64(row.data[0]) }, wallet: USER, mintRead: (m) => ({ ok: true, mint: feeConfigOf(pre.get(m)).mint }), nowMs: Date.now() });
    };
    empty = read(EMPTY);
    funded = read(FUNDED);
    for (const a of [empty, funded]) {
      const { config } = feeConfigOf(pre.get(a.mint as string));
      note(`${a.address}: amount ${a.amount} withheld ${withheldOf(a)} lamports ${a.lamports} mint ${a.mint} decimals ${a.decimals} mint-withheld ${config.withheldAmount} withdraw-authority ${config.withdrawWithheldAuthority} -> ${JSON.stringify(analyzeAccount(a).closability)}`);
    }
  });

  it('the analysis admits both through the harvest path', () => {
    expect(analyzeAccount(empty).closability).toEqual({ kind: 'close', harvest: true });
    expect(analyzeAccount(funded).closability).toEqual({ kind: 'burn-close', harvest: true });
  });

  it('without a harvest both still fail with custom 35', async () => {
    const a = await simulate([closeAccount({ account: EMPTY, destination: USER, owner: USER, program: 'token-2022' })]);
    const b = await simulate([burnChecked({ account: FUNDED, mint: funded.mint as string, authority: USER, amount: funded.amount as bigint, decimals: funded.decimals as number, program: 'token-2022' }), closeAccount({ account: FUNDED, destination: USER, owner: USER, program: 'token-2022' })]);
    note(`without harvest: empty ${JSON.stringify(a.err)}; funded ${JSON.stringify(b.err)}`);
    expect(JSON.stringify(a.err)).toBe('{"InstructionError":[0,{"Custom":35}]}');
    expect(JSON.stringify(b.err)).toBe('{"InstructionError":[1,{"Custom":35}]}');
  });

  it('the harvest alone moves each withheld amount to its mint', async () => {
    const addresses = [EMPTY, FUNDED, empty.mint as string, funded.mint as string];
    const sim = await simulate([empty, funded].map((a) => harvestWithheldTokensToMint({ mint: a.mint as string, sources: [a.address] })), addresses);
    expect(sim.err).toBeNull();
    for (const [i, a] of [empty, funded].entries()) {
      const before = feeConfigOf(pre.get(a.mint as string)).config.withheldAmount;
      const after = feeConfigOf(sim.accounts?.[2 + i]).config.withheldAmount;
      expect(after - before).toBe(withheldOf(a));
      note(`harvest alone: mint ${a.mint} withheld ${before} -> ${after} (+${after - before}, the account held ${withheldOf(a)})`);
    }
    note(`harvest alone: units per instruction ${unitsPerInstruction(sim.logs)}`);
  });

  async function prove(name: string, account: TokenAccount, t: CloseTransaction) {
    const mint = account.mint as string;
    const addresses = [USER, account.address as string, mint];
    const sim = await simulate(t.instructions, addresses);
    expect(sim.err, sim.logs.slice(-3).join(' | ')).toBeNull();
    keep(name, `R1.3: ${t.purpose} with a harvest for ${account.address}, with the post-state of the wallet, the account and the mint`);
    const before = stateMap(addresses, addresses.map((a) => pre.get(a) ?? null));
    const after = stateMap(addresses, sim.accounts ?? []);
    expect(verifyClosePlan(decodeTransaction(sim.assembled.bytes), t.purpose, clientTerms(t.plan), before, after, { maxBytes: BATCH.planningLimitBytes })).toEqual({ ok: true });
    const held = feeConfigOf(pre.get(mint)).config.withheldAmount;
    const now = feeConfigOf(sim.accounts?.[2]).config.withheldAmount;
    expect(now - held).toBe(withheldOf(account));
    // No authority: the harvest instruction names no signer.
    expect(t.instructions.filter((i) => i.programId === PROGRAM_IDS.token2022 && i.data[0] === 26).flatMap((i) => i.accounts.filter((m) => m.role.includes('signer')))).toEqual([]);
    note(`${name}: ok, ${sim.assembled.size} bytes, ${sim.unitsConsumed} units (${unitsPerInstruction(sim.logs)}); wallet +${(after.get(USER)?.lamports ?? 0n) - (before.get(USER)?.lamports ?? 0n)} lamports (account held ${account.lamports}); account after ${after.get(account.address)?.lamports ?? 'gone'}; mint withheld ${held} -> ${now}`);
  }

  it('empty account: harvest and close pass verifyClosePlan', async () => {
    await prove('r13-harvest-close', empty, closeTransaction(USER, [empty]));
  });

  it('funded account: burn, harvest, close pass verifyClosePlan', async () => {
    const approval = createGateApproved({ ask: NO_TYPING, expiresAt: Number.MAX_SAFE_INTEGER, account: funded.address, mint: funded.mint as NonNullable<TokenAccount['mint']>, rawAmount: funded.amount as NonNullable<TokenAccount['amount']>, decimals: funded.decimals as number, program: 'token-2022' });
    await prove('r13-harvest-burn-close', funded, closeTransaction(USER, [funded], [consent(approval)], 0));
  });

  it('failure modes on the live program: a wrong source is skipped silently; a mint without a fee setting or no mint fails', async () => {
    const skipped = await simulate([harvestWithheldTokensToMint({ mint: empty.mint as string, sources: [FUNDED] }), burnChecked({ account: FUNDED, mint: funded.mint as string, authority: USER, amount: funded.amount as bigint, decimals: funded.decimals as number, program: 'token-2022' }), closeAccount({ account: FUNDED, destination: USER, owner: USER, program: 'token-2022' })]);
    const noFee = await simulate([harvestWithheldTokensToMint({ mint: NO_FEE_MINT, sources: [EMPTY] })]);
    const noMint = await simulate([harvestWithheldTokensToMint({ mint: NO_MINT, sources: [EMPTY] })]);
    note(`wrong source: ${JSON.stringify(skipped.err)}, logged ${skipped.logs.some((l) => l.includes('Error harvesting from'))}; no fee setting: ${JSON.stringify(noFee.err)}; no mint: ${JSON.stringify(noMint.err)}`);
    expect(skipped.logs.some((l) => l.includes('Error harvesting from'))).toBe(true);
    expect(JSON.stringify(skipped.err)).toBe('{"InstructionError":[2,{"Custom":35}]}'); // the harvest "succeeded"; the close did not
    expect(noFee.err).not.toBeNull();
    expect(noMint.err).not.toBeNull();
  });
});
