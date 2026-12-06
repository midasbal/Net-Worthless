// `pnpm check`: every repository guard, in an order that fails fast and cheaply (roadmap R0.9).
//   source guards first (they read the working tree: docs, copy, render, secrets, deps, harness), then check:bundle, which reads the
//   production build and so needs `pnpm build` to have run. `pnpm check:source` runs the first group only (CI runs it before the
//   build, and check:bundle after).
import { format, repoRoot } from './lib/report.mjs';
import * as bundle from './bundle.mjs';
import * as copy from './copy.mjs';
import * as deps from './deps.mjs';
import * as docs from './docs.mjs';
import * as harness from './harness.mjs';
import * as render from './render.mjs';
import * as secrets from './secrets.mjs';

export const SOURCE = [['check:docs', docs], ['check:copy', copy], ['check:render', render], ['check:secrets', secrets], ['check:deps', deps], ['check:harness', harness]];
export const ALL = [...SOURCE, ['check:bundle', bundle]];

const group = process.argv[2] === 'source' ? SOURCE : ALL;
const root = repoRoot();
let failed = 0;
for (const [name, guard] of group) {
  const started = Date.now();
  const { findings, notes = [] } = await guard.check(root);
  for (const note of notes) console.log(`${name}: note: ${note}`);
  for (const f of findings) console.error(format(f));
  console.log(`${name}: ${findings.length === 0 ? 'ok' : `${findings.length} finding(s)`} (${Date.now() - started} ms)`);
  failed += findings.length;
}
console.log(failed === 0 ? `check: all ${group.length} guards ok` : `check: ${failed} finding(s)`);
process.exit(failed === 0 ? 0 : 1);
