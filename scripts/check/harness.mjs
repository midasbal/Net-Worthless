// check:harness (roadmap R0.9, R1.10, THREAT_MODEL): the developer harness (a route that drives close-empty, burn and sell with a
// real wallet) is never in a production build. R1.10 builds it; until then this guard asserts it does not exist anywhere, so a
// harness cannot appear unnoticed. When it exists, this file changes to enforce, in addition, what R1.10 will define:
//   - the route lives under one folder whose name contains "harness"; every file of it starts with a check of HARNESS_ENABLED
//   - HARNESS_ENABLED is declared in the environment schema and is empty in .env.example
//   - the manifests of a build made without the flag (`pnpm build` as CI runs it) list no harness route and no folder of that name
//     exists under .next/server/app
// Absence is checked in the source tree, in package scripts, in the environment files and, when a build exists, in the build.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { finding, runCli, sorted } from './lib/report.mjs';
import { readText, walk } from './lib/tree.mjs';

const GUARD = 'check:harness';
const NAMED = /harness/i;

export async function check(root) {
  const findings = [];
  const notes = [];
  for (const file of walk(root)) {
    const inScope = file.rel.startsWith('src/') || file.rel.startsWith('scripts/') || !file.rel.includes('/');
    if (!inScope || file.rel.startsWith('scripts/check/')) continue;
    if (NAMED.test(file.rel)) findings.push(finding(GUARD, 'exists', file.rel, 'a file or folder named like the developer harness: it does not exist yet (R1.10 builds it)'));
    if (/^(?:\.env\.example|src\/server\/env\.ts|package\.json)$/.test(file.rel)) {
      const text = readText(file) ?? '';
      text.split('\n').forEach((line, i) => {
        if (NAMED.test(line) && !/check:harness|scripts\/check\/harness/.test(line)) findings.push(finding(GUARD, 'exists', file.rel, 'a harness flag or script: it does not exist yet', i + 1));
      });
    }
  }
  const next = join(root, '.next');
  if (existsSync(join(next, 'BUILD_ID'))) {
    for (const rel of ['app-path-routes-manifest.json', 'routes-manifest.json']) {
      if (existsSync(join(next, rel)) && NAMED.test(readFileSync(join(next, rel), 'utf8'))) findings.push(finding(GUARD, 'in-build', `.next/${rel}`, 'the build lists a harness route'));
    }
    const app = join(next, 'server', 'app');
    if (existsSync(app) && readdirSync(app, { recursive: true }).some((p) => NAMED.test(String(p)))) findings.push(finding(GUARD, 'in-build', '.next/server/app', 'the build contains a harness route'));
  } else notes.push('no build found: the build is checked for the harness once `pnpm build` has run (CI runs it after the build)');
  notes.push('the harness does not exist yet: this guard asserts its absence; R1.10 adds the flag and route and extends this guard (see the header of scripts/check/harness.mjs)');
  return { findings: sorted(findings), notes };
}

await runCli(import.meta.url, GUARD, check);
