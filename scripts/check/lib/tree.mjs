// The working tree as the repository guards see it (roadmap R0.9): read straight from the file system, honouring .gitignore
// (the root file and any nested one) without ever running git. `.git` and `node_modules` are never entered. Symbolic links are
// not followed. Everything is sorted, so every guard reports in the same order on every run.
import { readdirSync, readFileSync, lstatSync, existsSync } from 'node:fs';
import { join, posix, sep } from 'node:path';

/** One .gitignore line as a matcher, or null for a blank line or a comment. */
export function parseIgnoreLine(raw, base = '') {
  let line = raw.replace(/\r$/, '');
  if (line === '' || line.startsWith('#')) return null;
  line = line.replace(/(?<!\\)\s+$/, '');
  let negate = false;
  if (line.startsWith('!')) {
    negate = true;
    line = line.slice(1);
  } else if (line.startsWith('\\!') || line.startsWith('\\#')) {
    line = line.slice(1);
  }
  const dirOnly = line.endsWith('/');
  if (dirOnly) line = line.slice(0, -1);
  if (line === '') return null;
  const anchored = line.includes('/');
  if (line.startsWith('/')) line = line.slice(1);
  let source = '';
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (c === '*') {
      if (line[i + 1] === '*') {
        const before = i === 0 || line[i - 1] === '/';
        const after = line[i + 2] === '/' || i + 2 === line.length;
        if (before && after) {
          source += line[i + 2] === '/' ? '(?:.*/)?' : '.*';
          i += line[i + 2] === '/' ? 2 : 1;
          continue;
        }
        i += 1;
      }
      source += '[^/]*';
    } else if (c === '?') source += '[^/]';
    else if (c === '[') {
      const end = line.indexOf(']', i + 2);
      if (end === -1) source += '\\[';
      else {
        source += `[${line.slice(i + 1, end).replace(/^!/, '^').replace(/\\/g, '\\\\')}]`;
        i = end;
      }
    } else if (c === '\\' && i + 1 < line.length) {
      i += 1;
      source += (line[i] ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    } else source += (c ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  const prefix = anchored ? '^' : '^(?:.*/)?';
  return { negate, dirOnly, re: new RegExp(`${prefix}${source}$`), base };
}

function loadRules(dir, rel) {
  const file = join(dir, '.gitignore');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .map((line) => parseIgnoreLine(line, rel))
    .filter((rule) => rule !== null);
}

/** True when the last rule that matches `rel` (a posix path from the root) says ignored. A parent that is ignored hides its children. */
export function isIgnored(rel, isDir, rules) {
  let ignored = false;
  for (const rule of rules) {
    if (rule.dirOnly && !isDir) continue;
    const inside = rule.base === '' ? rel : rel.startsWith(`${rule.base}/`) ? rel.slice(rule.base.length + 1) : null;
    if (inside === null) continue;
    if (rule.re.test(inside)) ignored = !rule.negate;
  }
  return ignored;
}

const NEVER_ENTER = new Set(['.git', 'node_modules']);

/**
 * Lists the files under `root`. Ignored files and folders are left out, except the folders named in `scanIgnored` (for example
 * `.next` or `.raw-capture`), which are entered although they are ignored. Each entry: `{ rel, abs, ignored }`.
 */
export function walk(root, options = {}) {
  const scanIgnored = new Set(options.scanIgnored ?? []);
  const out = [];
  const visit = (dir, rel, inherited, forced) => {
    const rules = [...inherited, ...loadRules(dir, rel)];
    let names;
    try {
      names = readdirSync(dir).sort();
    } catch {
      return;
    }
    for (const name of names) {
      if (NEVER_ENTER.has(name)) continue;
      const abs = join(dir, name);
      const childRel = rel === '' ? name : posix.join(rel, name);
      let stat;
      try {
        stat = lstatSync(abs);
      } catch {
        continue;
      }
      if (stat.isSymbolicLink()) continue;
      const isDir = stat.isDirectory();
      const ignored = forced || isIgnored(childRel, isDir, rules);
      if (isDir) {
        if (!ignored) visit(abs, childRel, rules, false);
        else if (forced || scanIgnored.has(childRel)) visit(abs, childRel, rules, true);
      } else if (stat.isFile() && (!ignored || forced)) {
        out.push({ rel: childRel, abs, ignored });
      }
    }
  };
  visit(root, '', [], false);
  return out;
}

const TEXT_EXTENSIONS = new Set(['ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs', 'json', 'jsonc', 'md', 'mdx', 'markdown', 'yml', 'yaml', 'css', 'scss', 'html', 'txt', 'toml', 'svg', 'example', 'env', 'sh', 'npmrc', 'nvmrc', 'gitignore']);
export const extensionOf = (rel) => {
  const base = posix.basename(rel);
  const dot = base.lastIndexOf('.');
  return dot === -1 ? '' : base.slice(dot + 1).toLowerCase();
};

/** The text of a file the guards treat as text, or null (too large, binary or not a text type). */
export function readText(file, options = {}) {
  const ext = extensionOf(file.rel);
  const base = posix.basename(file.rel);
  const known = TEXT_EXTENSIONS.has(ext) || base.startsWith('.env') || ['.gitignore', '.npmrc', '.nvmrc'].includes(base);
  if (!known && !options.any) return null;
  let buffer;
  try {
    buffer = readFileSync(file.abs);
  } catch {
    return null;
  }
  if (buffer.length > (options.maxBytes ?? 3_000_000) || buffer.includes(0)) return null;
  return buffer.toString('utf8');
}

export const toPosix = (path) => path.split(sep).join('/');

/** 1-based line number of an offset. */
export function lineOf(text, offset) {
  let line = 1;
  for (let i = 0; i < offset; i += 1) if (text.charCodeAt(i) === 10) line += 1;
  return line;
}
