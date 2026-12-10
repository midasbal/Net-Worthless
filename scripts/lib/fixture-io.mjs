import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { assertClean, redact } from './secrets.mjs';

export const ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const RAW_DIR = join(ROOT, '.raw-capture');
export const FIXTURE_DIR = join(ROOT, 'test', 'fixtures');

// The `:r06` entries are the separate budgets of the R0.6 live run (Helius 30, public RPC 15, Jupiter 6).
const CALL_CAPS = { coingecko: 40, helius: 20, jupiter: 12, 'helius:r06': 30, 'solana-rpc:r06': 15, 'jupiter:r06': 6, 'probe:publicnode': 10, 'probe:solana': 10, 'probe:onfinality': 10, 'jupiter:r06b': 4, 'helius:r06b': 10, 'provider:r06b': 12, 'provider:r06c': 6, 'coingecko:r07': 12, 'helius:r07': 10, 'jupiter:r07': 4, 'publicnode:r07': 8, 'coingecko:r07b': 4, 'jupiter:r07b': 12, 'helius:r07b': 2, 'coingecko:r08': 8, 'helius:r08': 8, 'jupiter:r08': 4, 'publicnode:r08': 4, 'helius:r08b': 3, 'jupiter:r11': 2, 'helius:r11': 40, 'helius:r11b': 10, 'helius:r12': 52, 'helius:r13': 20, 'helius:r14': 28, 'helius:r15': 40, 'helius:r16': 30, 'helius:r17': 25, 'helius:r18': 25, 'coingecko:r21': 30, 'helius:r21': 10, 'jupiter:r21': 6, 'coingecko:r22': 10, 'helius:r22': 5, 'jupiter:r22': 60, 'jupiter:r23': 6, 'jupiter:r24': 30, 'coingecko:r24': 6, 'helius:r24': 3, 'coingecko:r25': 6, 'coingecko:r26': 2, 'helius:r26': 1, 'coingecko:r31': 28, 'coingecko:r32': 2, 'helius:r32': 3, 'coingecko:r33': 2, 'coingecko:r34': 20, 'jupiter:r34': 20, 'helius:r34': 3, 'helius:r41': 37, 'coingecko:r41': 6, 'jupiter:r41': 6, 'helius:r42': 10, 'coingecko:r42': 10, 'jupiter:r42': 10, 'publicnode:r43': 20, 'jupiter:r43': 15, 'jupiter-build:r43': 5, 'helius:r43': 10, 'coingecko:r43': 10, 'publicnode:r43c': 10, 'helius:r43c': 5, 'helius:r51': 10, 'helius:n3': 10, 'jupiter:n3': 15, 'jupiter-build:n3': 4, 'publicnode:n3': 20, 'coingecko:n3': 3, 'jupiter-build:n4': 16, 'jupiter:n4': 20, 'helius:n4': 15, 'publicnode:n4': 25, 'helius:n5': 40, 'coingecko:n5': 60, 'jupiter:n5': 30, 'helius:n6': 150, 'coingecko:n6': 60, 'jupiter:n6': 40, 'jupiter-build:n6': 8, 'publicnode:n6': 60 };
const COUNTS_FILE = join(RAW_DIR, 'calls.json');

function writeText(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

/** Counts a live request against the per-upstream cap; the counter persists across runs in the raw buffer. */
export function spend(upstream, n = 1) {
  const counts = existsSync(COUNTS_FILE) ? JSON.parse(readFileSync(COUNTS_FILE, 'utf8')) : {};
  const used = counts[upstream] ?? 0;
  if (used + n > CALL_CAPS[upstream]) throw new Error(`${upstream} request budget (${CALL_CAPS[upstream]}) exhausted`);
  counts[upstream] = used + n;
  writeText(COUNTS_FILE, JSON.stringify(counts, null, 1));
  return counts[upstream];
}

export function callCounts() {
  return existsSync(COUNTS_FILE) ? JSON.parse(readFileSync(COUNTS_FILE, 'utf8')) : {};
}

const HEADER_ALLOWLIST = new Set(['content-type', 'cache-control', 'x-ratelimit-current', 'x-ratelimit-remaining', 'x-ratelimit-reset', 'retry-after', 'access-control-allow-origin', 'access-control-allow-methods', 'access-control-allow-headers', 'access-control-max-age', 'access-control-expose-headers', 'vary']);

export function pickHeaders(headers) {
  const out = {};
  for (const [key, value] of headers) if (HEADER_ALLOWLIST.has(key.toLowerCase())) out[key.toLowerCase()] = value;
  return out;
}

/** Builds the fixture object. `request.body` and `query` must already be free of secrets. */
export function buildFixture({ upstream, kind = 'recorded', origin, method, path, query = {}, requestBody, script, capturedAt, note, response }) {
  const provenance = { upstream, kind, origin, method, path, query, capturedAt: capturedAt ?? new Date().toISOString(), script };
  if (requestBody !== undefined) provenance.requestBody = requestBody;
  if (note) provenance.note = note;
  return { provenance, response };
}

/** Pretty JSON with arrays of plain numbers kept on one line (candle rows), so fixtures stay small and diff-friendly. */
export function formatJson(value) {
  return JSON.stringify(value, null, 1).replace(/\[\n\s*(-?[\d.eE+-]+(?:,\n\s*-?[\d.eE+-]+)*)\n\s*\]/g, (_m, body) => `[${body.replace(/,\n\s*/g, ', ')}]`);
}

/** Stage 1: write to the git-ignored raw buffer (redacted, then scanned). */
export function writeRaw(upstream, name, fixture) {
  // Upstream prose can hold an em dash, which no file here may (check:copy). Written as its JSON escape it parses to the same text.
  const text = redact(formatJson(fixture)).replaceAll('\u2014', '\\u2014');
  const path = join(RAW_DIR, upstream, `${name}.json`);
  assertClean(text, `raw ${upstream}/${name}`);
  writeText(path, text + '\n');
  return path;
}

/** Stage 2: only after a fresh scan of the raw file, copy it into test/fixtures. */
export function promote(upstream, name) {
  const raw = readFileSync(join(RAW_DIR, upstream, `${name}.json`), 'utf8');
  assertClean(raw, `fixture ${upstream}/${name}`);
  const dest = join(FIXTURE_DIR, upstream, `${name}.json`);
  writeText(dest, raw);
  return { dest, bytes: Buffer.byteLength(raw) };
}

export function capture(upstream, name, fixtureArgs) {
  writeRaw(upstream, name, buildFixture({ upstream, ...fixtureArgs }));
  return promote(upstream, name);
}

/** Parses a response text into the `response` block (JSON body when parseable, raw text otherwise). */
export function responseBlock(status, headers, text) {
  const block = { status, headers };
  try {
    block.body = JSON.parse(text);
  } catch {
    block.bodyText = text;
  }
  return block;
}
