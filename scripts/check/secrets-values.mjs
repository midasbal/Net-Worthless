// `pnpm check:secrets --values` (roadmap R0.10, THREAT_MODEL SV-11): FOR THE BUILDER ONLY. It reads the three provider keys by name
// from the builder's .env (/root/long-tail/.env, outside the repository), searches the working tree (the build output and the
// capture buffer included) and, when text is piped in, that text (for example the staged diff: `git diff --cached | pnpm
// check:secrets --values`), and prints one line per key: `<KEY_NAME>: <count>`. Nothing else: never a value, a length or a place.
// Any count above 0 fails; the way to find where is the history command in the checklist (a pipe, not an argument).
// Only the three names are read from the file; any other line is discarded unread. With no .env (CI, a fresh clone) it says so
// and exits 0. No automated run uses it except against a temporary fake .env in a temporary folder (test/guards.test.ts).
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { repoRoot } from './lib/report.mjs';
import { readText, walk } from './lib/tree.mjs';

export const KEY_NAMES = ['COINGECKO_API_KEY', 'HELIUS_API_KEY', 'JUPITER_API_KEY'];

/** The three keys from an env file's text, by name only (`NAME=value`, optional `export`, optional quotes). Others are never kept. */
export function readKeys(envText) {
  const keys = {};
  for (const line of envText.split('\n')) {
    const m = /^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m || !KEY_NAMES.includes(m[1] ?? '')) continue;
    const value = (m[2] ?? '').replace(/^(['"])(.*)\1$/, '$2');
    if (value !== '') keys[m[1] ?? ''] = value;
  }
  return keys;
}

const occurrences = (text, value) => (value === '' ? 0 : text.split(value).length - 1);

/**
 * `[{ name, count }]` (count of occurrences in the tree and in `stdinText`), or `[{ name, skipped: true }]` for a key that is not
 * set. The env file itself is not searched.
 */
export function countValues({ root, envFile, stdinText = '' }) {
  const keys = readKeys(readFileSync(envFile, 'utf8'));
  const counts = Object.fromEntries(KEY_NAMES.map((name) => [name, 0]));
  const search = (text) => {
    for (const [name, value] of Object.entries(keys)) counts[name] += occurrences(text, value);
  };
  search(stdinText);
  for (const file of walk(root, { scanIgnored: ['.next', '.raw-capture'] })) {
    if (resolve(file.abs) === resolve(envFile)) continue;
    const text = readText(file, { any: true, maxBytes: 20_000_000 });
    if (text !== null) search(text);
  }
  return KEY_NAMES.map((name) => (name in keys ? { name, count: counts[name] } : { name, skipped: true }));
}

async function readStdin() {
  if (process.stdin.isTTY) return '';
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

export async function valuesCli(argv = process.argv.slice(2)) {
  const option = (name) => {
    const at = argv.indexOf(name);
    return at === -1 ? undefined : argv[at + 1];
  };
  const root = option('--root') ?? repoRoot();
  const envFile = option('--env') ?? resolve(root, '..', '.env');
  if (!existsSync(envFile)) {
    console.log('check:secrets --values: skipped (no .env file here; this mode is for the builder)');
    return 0;
  }
  const results = countValues({ root, envFile, stdinText: await readStdin() });
  for (const r of results) console.log(r.skipped ? `${r.name}: not set` : `${r.name}: ${r.count}`);
  return results.some((r) => !r.skipped && r.count > 0) ? 1 : 0;
}
