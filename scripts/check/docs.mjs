// check:docs (roadmap R0.9, SPEC 17): the only Markdown files in the repository are README.md and FEEDBACK.md, at the root, and
// no planning document appears under its name anywhere. Planning lives outside the repository (/root/long-tail/planning).
import { posix } from 'node:path';

import { finding, runCli, sorted } from './lib/report.mjs';
import { walk } from './lib/tree.mjs';

const GUARD = 'check:docs';
const MARKDOWN = /\.(md|mdx|markdown|mdown|mkd)$/i;
const ALLOWED = new Set(['README.md', 'FEEDBACK.md']);
// SPEC, ROADMAP, THREAT_MODEL, BUILD_NOTES, FEEDBACK_LOG, the R0x design notes and the R0.10 checklist, in any extension and any letter case.
const PLANNING_NAME = /^(spec|roadmap|threat[_-]?model|build[_-]?notes|feedback[_-]?log|r\d{2,3}[_-](?:design|checklist))$/i;

export async function check(root) {
  const findings = [];
  for (const file of walk(root)) {
    const base = posix.basename(file.rel);
    if (MARKDOWN.test(base) && !ALLOWED.has(file.rel)) findings.push(finding(GUARD, 'markdown', file.rel, 'Markdown files other than README.md and FEEDBACK.md at the repository root do not belong here'));
    const stem = base.replace(/\.[^.]*$/, '');
    if (PLANNING_NAME.test(stem) || PLANNING_NAME.test(base)) findings.push(finding(GUARD, 'planning-name', file.rel, 'a planning document name used as a file name; planning notes live outside the repository'));
  }
  // A folder named like a planning document counts too.
  const seen = new Set();
  for (const file of walk(root)) {
    const parts = file.rel.split('/').slice(0, -1);
    parts.forEach((part, i) => {
      const dir = parts.slice(0, i + 1).join('/');
      if (!seen.has(dir) && PLANNING_NAME.test(part)) {
        seen.add(dir);
        findings.push(finding(GUARD, 'planning-name', dir, 'a folder named like a planning document'));
      }
    });
  }
  return { findings: sorted(findings) };
}

await runCli(import.meta.url, GUARD, check);
