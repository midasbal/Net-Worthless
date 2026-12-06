// The R1.1 reader over recorded Helius answers: the real route handler and Helius client run over a network that answers each
// request from the fixture recorded for exactly that request (method and params), and the real reader sits on top.
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

import { createRpcCall, readWallet } from '@client/account-reader';

import { makeApi } from './api';
import { loadFixture } from './fixtures';
import { START, type Step } from './upstream';

export const WALLETS = {
  tidy: 'GfE9RfiszsSiXiryNM4JsuncczLoCGHqCFod2gK1kwCk',
  many: '4mAeCBbUuRotXviibCCUQb6suij7fWoVv7sZvwvyG5XW',
  t22: '358bvNCFoax3gMbtRT9R838VG3mKcBfrC98ZNrpZWpZJ',
} as const;
export type WalletId = keyof typeof WALLETS;

const DIR = join(__dirname, '..', 'fixtures', 'helius');

/** What Helius said to exactly this request, for every recorded request of a wallet. */
export function recordedAnswers(id: WalletId): Map<string, Step> {
  const index = new Map<string, Step>();
  for (const file of readdirSync(DIR)) {
    if (!new RegExp(`^(accounts-v2|mints)-${id}-(?!limit100).*\\.json$`).test(file)) continue;
    const fixture = loadFixture('helius', file.replace(/\.json$/, ''));
    const request = fixture.provenance.requestBody as { method: string; params: unknown[] };
    index.set(JSON.stringify([request.method, request.params]), { status: fixture.response.status, headers: { ...fixture.response.headers }, bodyText: fixture.response.bodyText ?? JSON.stringify(fixture.response.body) });
  }
  return index;
}

export function readerOver(answers: Map<string, Step>) {
  const asked: string[] = [];
  const api = makeApi({
    helius: (body) => {
      const key = JSON.stringify([body.method, body.params]);
      asked.push(key);
      return answers.get(key) ?? { status: 500, body: { error: 'no recorded answer for this request' } };
    },
  });
  const urls: string[] = [];
  const rpc = createRpcCall({
    fetch: (url, init) => {
      urls.push(String(url));
      return api.routes.rpc(new Request(`https://app.test${String(url)}`, init));
    },
  });
  return { api, rpc, asked, urls, clock: { now: () => START } };
}

export async function readRecorded(id: WalletId) {
  const world = readerOver(recordedAnswers(id));
  const reading = await readWallet(WALLETS[id], { rpc: world.rpc, clock: world.clock });
  return { ...world, reading };
}
