// Findings and the command line shared by every guard. A finding names the file, the line and the rule: never the matched text
// (it may be a secret), and never an absolute path.
import { pathToFileURL, fileURLToPath } from 'node:url';

/** @typedef {{ guard: string, rule: string, file: string, line?: number, message: string }} Finding */

export const finding = (guard, rule, file, message, line) => (line === undefined ? { guard, rule, file, message } : { guard, rule, file, line, message });

export const repoRoot = () => fileURLToPath(new URL('../../../', import.meta.url));

/** By file, then line, then rule: the same order on every run. */
const order = (x, y) => (x < y ? -1 : x > y ? 1 : 0); // code points, not the locale
export const sorted = (findings) => [...findings].sort((a, b) => order(a.file, b.file) || (a.line ?? 0) - (b.line ?? 0) || order(a.rule, b.rule));

export function format(f) {
  return `${f.guard}: ${f.file}${f.line === undefined ? '' : `:${f.line}`}  [${f.rule}] ${f.message}`;
}

/**
 * Runs `check(root)` when this module is the entry point. Prints notes (what is pending), then findings; exits 1 on any finding.
 * `check` returns `{ findings, notes? }`.
 */
export async function runCli(metaUrl, name, check) {
  if (process.argv[1] === undefined || metaUrl !== pathToFileURL(process.argv[1]).href) return;
  const started = Date.now();
  const { findings, notes = [] } = await check(repoRoot());
  for (const note of notes) console.log(`${name}: note: ${note}`);
  for (const f of findings) console.error(format(f));
  console.log(`${name}: ${findings.length === 0 ? 'ok' : `${findings.length} finding(s)`} (${Date.now() - started} ms)`);
  process.exit(findings.length === 0 ? 0 : 1);
}
