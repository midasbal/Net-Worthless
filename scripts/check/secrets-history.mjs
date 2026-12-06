// The pre-publication history scan (roadmap R0.10, THREAT_MODEL GAP-14): the patterns of check:secrets over EVERY commit, not
// only the tree. The builder runs it; this file never runs git, it reads what git prints:
//
//   git log --all --no-color -p --no-ext-diff --pretty=format:'commit %H' | node scripts/check/secrets-history.mjs
//
// It reads only the added lines of each file in each commit, and prints `commit file rule` (the first 12 characters of the commit,
// the path, the rule), never the matched text. The same allowlist as check:secrets applies. Exit 1 on any finding.
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

import { allowedSet, scanName, scanText } from './secrets.mjs';

/** @param {AsyncIterable<string>} lines */
export async function scanHistory(lines) {
  const allowed = allowedSet();
  const found = [];
  let commit = '';
  let file = '';
  let added = [];
  const flush = () => {
    if (file !== '' && added.length > 0) {
      for (const hit of scanText(added.join('\n'), file, allowed)) found.push({ commit: commit.slice(0, 12), file, rule: hit.rule });
    }
    added = [];
  };
  for await (const line of lines) {
    if (line.startsWith('commit ') && /^commit [0-9a-f]{40}$/.test(line)) {
      flush();
      commit = line.slice(7);
      file = '';
    } else if (line.startsWith('diff --git ')) {
      flush();
      file = '';
    } else if (line.startsWith('+++ b/')) {
      file = line.slice(6);
      for (const hit of scanName(file)) found.push({ commit: commit.slice(0, 12), file, rule: hit.rule });
    } else if (line.startsWith('+') && !line.startsWith('+++')) added.push(line.slice(1));
  }
  flush();
  const unique = new Map(found.map((f) => [`${f.commit}\0${f.file}\0${f.rule}`, f]));
  return [...unique.values()];
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const found = await scanHistory(createInterface({ input: process.stdin, crlfDelay: Infinity }));
  for (const f of found) console.error(`secrets-history: ${f.commit} ${f.file}  [${f.rule}]`);
  console.log(found.length === 0 ? 'secrets-history: ok' : `secrets-history: ${found.length} finding(s)`);
  process.exit(found.length === 0 ? 0 : 1);
}
