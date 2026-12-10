// Diagnosis for n3 (test:live): which instructions Jupiter's /swap/v2/build returns for the partial sale of EPCT that the verifier
// refused with `unknown_discriminator`. One build request (build budget: the last of 4), no Helius, nothing signed or sent. Writes the
// program of each instruction and the first bytes of its data to .raw-capture/n3-notes.txt: no address of the wallet, no key.
import { appendFileSync } from 'node:fs';

import { it } from 'vitest';

import { createJupiterBuildClient } from '@server/clients/jupiter-build';
import { createServerIo } from '@server/io';

import { spend } from '../../scripts/lib/fixture-io.mjs';
import { WALLETS } from '../support/reader';

const note = (line: string) => appendFileSync(new URL('../../.raw-capture/n3-notes.txt', import.meta.url), `${line}\n`);

it('lists what Jupiter built', async () => {
  const io = createServerIo('direct', () => undefined);
  const client = createJupiterBuildClient({ apiKey: process.env['JUPITER_API_KEY'] ?? '', io: { ...io, fetch: (input, init) => (spend('jupiter:n3'), spend('jupiter-build:n3'), io.fetch(input, init)) } });
  const built = await client.build({ inputMint: 'CvB1ztJvpYQPvdPBePtRzjL4aQidjydtUz61NWgcgQtP', outputMint: 'So11111111111111111111111111111111111111112', amount: 28_998_137_211n, taker: WALLETS.many, slippageBps: 100 });
  note(`--- diagnosis ${new Date().toISOString()}: build ${built.kind}`);
  if (built.kind !== 'ok') return;
  const hex = (bytes: Uint8Array, n: number) => [...bytes.slice(0, n)].map((b) => b.toString(16).padStart(2, '0')).join(' ');
  for (const [i, ix] of built.parts.instructions.entries()) {
    const data = ix.data as unknown as Uint8Array;
    note(`instruction ${i}: program ${ix.programId}, ${ix.accounts.length} accounts, ${data.length} data bytes, first bytes ${hex(data, 8)}`);
  }
  note(`lookup tables: ${built.tableAddresses.length}`);
}, 60_000);
