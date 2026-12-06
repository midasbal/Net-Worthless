// check:secrets (roadmap R0.9, THREAT_MODEL SV-11, GAP-19). Pattern scan of the working tree: no key, no keypair, no private key.
// It reads NO environment variable (so it needs no key and cannot echo one) and prints the file, the line and the rule, never the
// matched text. It honours .gitignore and also enters `.next` (the build output, which the roadmap says to search) and
// `.raw-capture` (the capture buffer: a key must not sit there either).
//   - a URL query `api-key=<value>`, and `x-api-key`, `x-cg-pro-api-key` or `x-cg-demo-api-key` with a literal value
//   - `COINGECKO_API_KEY`, `HELIUS_API_KEY` or `JUPITER_API_KEY` assigned a literal value
//   - the shapes of the three providers' keys: CoinGecko `CG-...`; Helius and Jupiter keys are UUIDs, counted only next to a
//     name that says what they are (a bare UUID is a request id in half our fixtures)
//   - a Solana keypair: 64 numbers 0 to 255 in a JSON array, a Base58 string of 64 bytes or 128 hex characters, in each case only
//     when the last 32 bytes are the Ed25519 public key of the first 32 (a transaction signature has the same length and is not one)
//   - a 32-byte seed (64 hex characters, or 43 to 44 Base58 characters) assigned to a name such as seed, secret or private key
//   - PEM private keys, and files that are named like key material
// `--values` is the builder's mode (secrets-values.mjs): it reads his .env by key name and counts where the values appear.
// "A literal value" means 20 or more characters with at least four digits: `test-key-not-real` and `k1` in tests are not keys.
import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import { pathToFileURL } from 'node:url';

import { SECRET_ALLOWLIST } from './allowlist.mjs';
import { decodeBase58, isKeypair } from './lib/keys.mjs';
import { finding, runCli, sorted } from './lib/report.mjs';
import { lineOf, readText, walk } from './lib/tree.mjs';

const GUARD = 'check:secrets';
const SCAN_IGNORED = ['.next', '.raw-capture'];

const looksLikeAKey = (value) => value.length >= 20 && (value.match(/\d/g) ?? []).length >= 4 && !/^(?:not-used|placeholder)/i.test(value);
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const hex = (text) => Uint8Array.from(text.match(/../g) ?? [], (b) => parseInt(b, 16));

/** @type {{ rule: string, re: RegExp, test?: (m: RegExpExecArray) => boolean, secret?: (m: RegExpExecArray) => string, message: string }[]} */
const PATTERNS = [
  { rule: 'api-key-url', re: /[?&]api[-_]?key=([A-Za-z0-9_-]{8,})/gi, test: (m) => looksLikeAKey(m[1] ?? ''), message: 'a URL query with an api-key value' },
  { rule: 'key-header', re: /x-(?:cg-pro-|cg-demo-)?api-key["']?\s*[:=]\s*["'`]([^"'`\s${}]{8,})["'`]/gi, test: (m) => looksLikeAKey(m[1] ?? ''), message: 'an API key header with a literal value' },
  { rule: 'key-assignment', re: /\b(?:COINGECKO|HELIUS|JUPITER)_API_KEY["']?\s*[:=]\s*["']?([^\s"',;#)}]{8,})/g, test: (m) => looksLikeAKey(m[1] ?? ''), message: 'a provider key variable assigned a literal value' },
  { rule: 'coingecko-key', re: /\bCG-[A-Za-z0-9]{18,}\b/g, message: 'a string shaped like a CoinGecko key' },
  { rule: 'uuid-key', re: /\b(?:api[-_ ]?key|apikey|x-api-key|helius|jupiter|coingecko)\b["']?[^\n]{0,12}?\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, message: 'a UUID next to a provider or key name (the shape of the Helius and Jupiter keys)' },
  { rule: 'keypair-json', re: /\[\s*(?:\d{1,3}\s*,\s*){63}\d{1,3}\s*\]/g, test: (m) => {
    const numbers = (m[0].match(/\d+/g) ?? []).map(Number);
    return numbers.every((n) => n <= 255) && isKeypair(Uint8Array.from(numbers));
  }, message: 'a Solana keypair as a JSON array of 64 bytes' },
  { rule: 'keypair-base58', re: /\b[1-9A-HJ-NP-Za-km-z]{86,88}\b/g, test: (m) => {
    const bytes = decodeBase58(m[0]);
    return bytes !== null && bytes.length === 64 && isKeypair(bytes);
  }, message: 'a Solana keypair as a Base58 string' },
  { rule: 'keypair-hex', re: /\b[0-9a-fA-F]{128}\b/g, test: (m) => isKeypair(hex(m[0])), message: 'a Solana keypair as 128 hex characters' },
  { rule: 'seed-assignment', re: /\b(?:seed|secret(?:key)?|private[_-]?key|keypair)["']?\s*[:=]\s*["']([0-9a-fA-F]{64}|[1-9A-HJ-NP-Za-km-z]{43,44})["']/gi, secret: (m) => m[1] ?? '', message: 'a 32-byte seed assigned to a name that says it is secret' },
  { rule: 'pem', re: /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/g, message: 'a PEM private key' },
];

const KEY_FILE = /^(?:id\.json|.*keypair.*\.json|.*\.pem|.*\.key|secrets?\.(?:json|txt|env|yml|yaml))$/i;

/** Scans one text for every pattern: `[{ rule, line, message }]`, never the matched text. `allowed` is the set of allowlisted `file\0sha256`. */
export function scanText(text, file, allowed = new Set()) {
  const out = [];
  const seen = new Set();
  for (const { rule, re, test, secret, message } of PATTERNS) {
    re.lastIndex = 0;
    for (let m = re.exec(text); m !== null; m = re.exec(text)) {
      if (test && !test(m)) continue;
      if (secret && allowed.has(`${file}\0${sha256(secret(m))}`)) continue;
      const line = lineOf(text, m.index);
      if (seen.has(`${rule}:${line}`)) continue;
      seen.add(`${rule}:${line}`);
      out.push({ rule, line, message });
    }
  }
  return out;
}

/** Findings for a file name alone: environment files and names of key material. */
export function scanName(rel) {
  const out = [];
  const base = posix.basename(rel);
  if (base.startsWith('.env') && rel !== '.env.example') out.push({ rule: 'env-file', message: 'an environment file other than the root .env.example does not belong in the repository' });
  if (rel.split('/').includes('.keypairs') || KEY_FILE.test(base)) out.push({ rule: 'key-file', message: 'a file named like key material' });
  return out;
}

export const allowedSet = () => new Set(SECRET_ALLOWLIST.map((e) => `${e.file}\0${e.sha256}`));

export async function check(root, options = {}) {
  const findings = [];
  const allowed = allowedSet();
  for (const file of walk(root, { scanIgnored: options.scanIgnored ?? SCAN_IGNORED })) {
    for (const hit of scanName(file.rel)) findings.push(finding(GUARD, hit.rule, file.rel, hit.message));
    const text = readText(file, { any: true, maxBytes: 20_000_000 });
    if (text === null) continue;
    for (const hit of scanText(text, file.rel, allowed)) findings.push(finding(GUARD, hit.rule, file.rel, hit.message, hit.line));
  }
  return { findings: sorted(findings) };
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href && process.argv.includes('--values')) {
  const { valuesCli } = await import('./secrets-values.mjs');
  process.exit(await valuesCli());
} else {
  await runCli(import.meta.url, GUARD, check);
}
