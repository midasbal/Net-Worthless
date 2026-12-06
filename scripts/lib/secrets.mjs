// Secret scan shared by the capture scripts, the fixture linter and the offline test.
// It reports WHAT was found (never the value). Key values are compared only when the three variables are present.
export const KEY_NAMES = ['COINGECKO_API_KEY', 'HELIUS_API_KEY', 'JUPITER_API_KEY'];

const PATTERNS = [
  { name: 'api-key= parameter', re: /api-key=/i },
  { name: 'x-api-key header with a value', re: /x-api-key["']?\s*[:=]\s*["']?[^\s"',}]/i },
  { name: 'x-cg-pro-api-key header with a value', re: /x-cg-pro-api-key["']?\s*[:=]\s*["']?[^\s"',}]/i },
];

/** Reads the three keys by name from the process environment (nothing else is read). */
export function readKeys() {
  const keys = {};
  for (const name of KEY_NAMES) {
    const value = process.env[name];
    if (value) keys[name] = value;
  }
  return keys;
}

/** Returns findings as `{ kind, name }`; the matched text and the key values are never returned. */
export function findSecrets(text, keys = readKeys()) {
  const findings = [];
  for (const [name, value] of Object.entries(keys)) {
    if (value.length >= 8 && text.includes(value)) findings.push({ kind: 'key value', name });
  }
  for (const { name, re } of PATTERNS) {
    if (re.test(text)) findings.push({ kind: 'pattern', name });
  }
  return findings;
}

/** Replaces key values with a placeholder; call before `assertClean`. */
export function redact(text, keys = readKeys()) {
  let out = text;
  for (const [name, value] of Object.entries(keys)) {
    if (value.length >= 8) out = out.split(value).join(`<redacted:${name}>`);
  }
  return out;
}

export function assertClean(text, label, keys = readKeys()) {
  const findings = findSecrets(text, keys);
  if (findings.length > 0) {
    const summary = findings.map((f) => `${f.kind}: ${f.name}`).join('; ');
    throw new Error(`refusing to write ${label}: secret scan found ${summary}`);
  }
}
