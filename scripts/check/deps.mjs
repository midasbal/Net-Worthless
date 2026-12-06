// check:deps (roadmap R0.9, rule X7, THREAT_MODEL GAP-18, DC-1, DC-2): the supply chain, offline.
//   1. every dependency is pinned to one exact version (no range, tag, URL or workspace link), overrides included
//   2. no dependency is unused: each is imported somewhere, or its binary is called by a package script, or another direct
//      dependency lists it as a peer (react-dom for Next, eslint for typescript-eslint), or it is the @types of one of those
//   3. pnpm-lock.yaml agrees with package.json: the same names, and each specifier equals the pinned version
//   4. every installed package has an allowed licence (LICENSE_ALLOWLIST below, with exceptions named one by one)
//   5. install scripts stay off: `strictDepBuilds: true` and an empty `allowBuilds`
//   6. every GitHub Action is pinned by its full 40-character commit SHA; workflows hold read-only permissions, no secrets and no
//      `pull_request_target`
//   7. engines, packageManager, .nvmrc and .npmrc are what R0.1 recorded; vercel.json deploys `main` only and to one region (R0.10)
// `pnpm audit` needs the network and is the builder's checkpoint command; this guard never touches it.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { finding, runCli, sorted } from './lib/report.mjs';
import { extensionOf, readText, walk } from './lib/tree.mjs';

const GUARD = 'check:deps';

/** What R0.1 recorded (ROADMAP R0.1, rule X7). Changing any of it is a deliberate edit of this file. */
export const RECORDED = { packageManager: 'pnpm@12.25.1', nodeRange: '>=22.12.0 <23', npmrc: ['save-exact=true', 'engine-strict=true'] };

/** SPDX identifiers whose terms we accept for packages we install. */
export const LICENSE_ALLOWLIST = ['MIT', 'ISC', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', '0BSD', 'BlueOak-1.0.0', 'CC0-1.0', 'Unlicense', 'Python-2.0', 'CC-BY-4.0', 'MIT-0'];
/**
 * Named exceptions: a package whose licence is not on the list, and why it is accepted. `names` is an exact regular expression
 * over the package name; `licence` must be the licence found, so a change of licence is caught again.
 */
export const LICENSE_EXCEPTIONS = [
  { names: /^@img\/sharp-libvips-[a-z0-9-]+$/, licence: 'LGPL-3.0-or-later', reason: 'libvips, a separate prebuilt shared library that Next installs as an optional dependency of sharp (its image optimiser); used dynamically and unmodified, never copied into our code or our bundles' },
  { names: /^lightningcss(?:-[a-z0-9-]+)?$/, licence: 'MPL-2.0', reason: 'Next\'s build-time CSS transformer: file-level copyleft, unmodified, a build tool that is not part of any bundle we ship' },
  { names: /^axe-core$/, licence: 'MPL-2.0', reason: 'a dependency of eslint-plugin-jsx-a11y (lint only): file-level copyleft, unmodified, not shipped' },
];

/**
 * A direct dependency that nothing imports on purpose: it pins the version of a package that another direct dependency also
 * pulls in, so an install cannot float to one whose peer range excludes our TypeScript (R0.1). `parent` must list it itself.
 */
export const PINNED_TRANSITIVE = [
  { name: 'typescript-eslint', parent: 'eslint-config-next', reason: 'exact pin of the version that supports TypeScript 6.0.3; eslint-config-next depends on it with a range (R0.1)' },
];

const EXACT = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const SHA = /^[0-9a-f]{40}$/;

const readJson = (root, rel) => JSON.parse(readFileSync(join(root, rel), 'utf8'));
const packageName = (spec) => (spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : (spec.split('/')[0] ?? spec));

/** `importers['.']` of pnpm-lock.yaml: { dependencies: {name: {specifier, version}}, ... }. */
export function lockImporter(text) {
  const out = {};
  const lines = text.split('\n');
  let inImporters = false;
  let inRoot = false;
  let section = null;
  let name = null;
  for (const line of lines) {
    if (/^\S/.test(line)) {
      inImporters = line.startsWith('importers:');
      inRoot = false;
      continue;
    }
    if (!inImporters) continue;
    if (/^ {2}\S/.test(line)) {
      inRoot = /^ {2}'?\.'?:\s*$/.test(line);
      section = null;
      continue;
    }
    if (!inRoot) continue;
    let m = /^ {4}(dependencies|devDependencies|optionalDependencies):\s*$/.exec(line);
    if (m) {
      section = m[1];
      out[section] = {};
      name = null;
      continue;
    }
    m = /^ {6}'?([^':]+)'?:\s*$/.exec(line);
    if (m && section) {
      name = m[1];
      out[section][name] = {};
      continue;
    }
    m = /^ {8}(specifier|version):\s*(.+?)\s*$/.exec(line);
    if (m && section && name) out[section][name][m[1]] = (m[2] ?? '').replace(/^'|'$/g, '');
  }
  return out;
}

/** True when every alternative of an SPDX expression is covered: `A OR B` needs one allowed side, `A AND B` needs both. */
export function licenceAllowed(expression, allowed) {
  const text = String(expression).replace(/[()]/g, ' ').trim();
  return text.split(/\s+OR\s+/i).some((alt) => alt.split(/\s+AND\s+/i).every((id) => allowed.includes(id.trim())));
}

function importsOf(text) {
  const names = new Set();
  for (const m of text.matchAll(/(?:\bfrom|\bimport|\brequire\(|\bimport\()\s*['"]([^'"]+)['"]/g)) {
    const spec = m[1] ?? '';
    if (!spec.startsWith('.') && !spec.startsWith('/') && !spec.startsWith('node:') && !spec.startsWith('@core/') && !spec.startsWith('@server/') && !spec.startsWith('@client/') && !spec.startsWith('@ui/')) names.add(packageName(spec));
  }
  return names;
}

function installedPackageJson(root, name) {
  const file = join(root, 'node_modules', name, 'package.json');
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
}

export async function check(root) {
  const findings = [];
  const pkg = readJson(root, 'package.json');
  const direct = { ...pkg.dependencies, ...pkg.devDependencies, ...pkg.optionalDependencies };

  // 1. pins
  for (const [group, list] of [['dependencies', pkg.dependencies], ['devDependencies', pkg.devDependencies], ['optionalDependencies', pkg.optionalDependencies], ['pnpm.overrides', pkg.pnpm?.overrides], ['overrides', pkg.overrides]]) {
    for (const [name, version] of Object.entries(list ?? {})) if (!EXACT.test(String(version))) findings.push(finding(GUARD, 'pin', 'package.json', `${group}: "${name}" is not pinned to one exact version`));
  }

  // 2. unused
  const imported = new Set();
  const configs = [];
  for (const file of walk(root)) {
    if (!['ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs'].includes(extensionOf(file.rel))) continue;
    const text = readText(file);
    if (text === null) continue;
    for (const name of importsOf(text)) imported.add(name);
    if (!file.rel.includes('/')) configs.push(text);
  }
  const scripts = Object.values(pkg.scripts ?? {}).join('\n');
  const tsconfig = existsSync(join(root, 'tsconfig.json')) ? readText({ rel: 'tsconfig.json', abs: join(root, 'tsconfig.json') }) ?? '' : '';
  const typesListed = new Set([...tsconfig.matchAll(/"types"\s*:\s*\[([^\]]*)\]/g)].flatMap((m) => [...(m[1] ?? '').matchAll(/"([^"]+)"/g)].map((x) => x[1])));
  const peers = new Set();
  for (const name of Object.keys(direct)) for (const peer of Object.keys(installedPackageJson(root, name)?.peerDependencies ?? {})) peers.add(peer);
  const usedBySomething = (name) => {
    if (imported.has(name) || peers.has(name)) return true;
    const pinned = PINNED_TRANSITIVE.find((e) => e.name === name);
    if (pinned && direct[pinned.parent] !== undefined && name in (installedPackageJson(root, pinned.parent)?.dependencies ?? {})) return true;
    const bins = installedPackageJson(root, name)?.bin;
    const binNames = typeof bins === 'string' ? [name.replace(/^@[^/]+\//, '')] : Object.keys(bins ?? {});
    if (binNames.some((bin) => new RegExp(`(^|[\\s;&|])${bin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\s|$)`).test(scripts))) return true;
    if (name === 'eslint-import-resolver-typescript') return configs.some((c) => /['"]import\/resolver['"]\s*:\s*\{\s*typescript\b/.test(c));
    return false;
  };
  for (const name of Object.keys(direct)) {
    if (name.startsWith('@types/')) {
      const base = name.slice(7);
      const real = base.includes('__') ? `@${base.replace('__', '/')}` : base;
      if (!(typesListed.has(base) || imported.has(real) || imported.has(base) || peers.has(real))) findings.push(finding(GUARD, 'unused', 'package.json', `"${name}" is unused: nothing imports "${real}" and tsconfig lists no such type`));
    } else if (!usedBySomething(name)) findings.push(finding(GUARD, 'unused', 'package.json', `"${name}" is unused: no import, no script binary and no peer requirement`));
  }

  // 3. lockfile
  if (!existsSync(join(root, 'pnpm-lock.yaml'))) findings.push(finding(GUARD, 'lockfile', 'pnpm-lock.yaml', 'the lockfile is missing'));
  else {
    const lock = lockImporter(readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8'));
    const locked = { ...lock.dependencies, ...lock.devDependencies, ...lock.optionalDependencies };
    for (const [name, version] of Object.entries(direct)) {
      if (!locked[name]) findings.push(finding(GUARD, 'lockfile', 'pnpm-lock.yaml', `"${name}" is in package.json and not in the lockfile`));
      else if (locked[name].specifier !== version) findings.push(finding(GUARD, 'lockfile', 'pnpm-lock.yaml', `"${name}": the lockfile says ${locked[name].specifier ?? 'nothing'}, package.json says ${version}`));
    }
    for (const name of Object.keys(locked)) if (!(name in direct)) findings.push(finding(GUARD, 'lockfile', 'pnpm-lock.yaml', `"${name}" is in the lockfile and not in package.json`));
  }

  // 4. licences
  const store = join(root, 'node_modules', '.pnpm');
  if (!existsSync(store)) findings.push(finding(GUARD, 'licence', 'node_modules', 'dependencies are not installed: run pnpm install before the licence check'));
  else {
    for (const dir of readdirSync(store).sort()) {
      if (dir === 'node_modules' || dir.startsWith('lock.')) continue;
      const at = dir.indexOf('@', 1);
      if (at === -1) continue;
      const name = dir.slice(0, at).replace('+', '/');
      const file = join(store, dir, 'node_modules', name, 'package.json');
      if (!existsSync(file)) continue;
      const info = JSON.parse(readFileSync(file, 'utf8'));
      const licence = typeof info.license === 'string' ? info.license : info.license?.type ?? (Array.isArray(info.licenses) ? info.licenses.map((l) => l.type).join(' OR ') : 'UNKNOWN');
      if (licenceAllowed(licence, LICENSE_ALLOWLIST) || LICENSE_EXCEPTIONS.some((e) => e.names.test(name) && e.licence === licence)) continue;
      findings.push(finding(GUARD, 'licence', `node_modules/.pnpm/${dir.split('_')[0]}`, `${name} is licensed "${licence}", which is not on the allowlist`));
    }
  }

  // 5. install scripts
  const workspace = existsSync(join(root, 'pnpm-workspace.yaml')) ? readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8') : '';
  if (!/^strictDepBuilds:\s*true\s*$/m.test(workspace)) findings.push(finding(GUARD, 'install-scripts', 'pnpm-workspace.yaml', 'strictDepBuilds must be true'));
  if (!/^allowBuilds:\s*\{\s*\}\s*$/m.test(workspace)) findings.push(finding(GUARD, 'install-scripts', 'pnpm-workspace.yaml', 'allowBuilds must be empty: a dependency that needs an install script needs a written reason first'));

  // 6. workflows
  const workflowDir = join(root, '.github', 'workflows');
  const workflows = existsSync(workflowDir) ? readdirSync(workflowDir).filter((n) => /\.ya?ml$/.test(n)).sort() : [];
  for (const name of workflows) {
    const rel = `.github/workflows/${name}`;
    const lines = readFileSync(join(workflowDir, name), 'utf8').split('\n');
    lines.forEach((line, i) => {
      const code = line.replace(/\s#.*$/, '');
      const uses = /^\s*-?\s*uses:\s*(\S+)/.exec(code);
      if (uses) {
        const [target, ref] = (uses[1] ?? '').split('@');
        if (!target?.startsWith('./') && !(ref !== undefined && SHA.test(ref))) findings.push(finding(GUARD, 'action-pin', rel, `"${target}" is not pinned to a full 40-character commit SHA`, i + 1));
      }
      if (/\bpull_request_target\b/.test(code)) findings.push(finding(GUARD, 'workflow', rel, 'pull_request_target runs with write access and secrets', i + 1));
      if (/\$\{\{\s*secrets\./.test(code)) findings.push(finding(GUARD, 'workflow', rel, 'CI holds no secrets (it runs offline tests only)', i + 1));
      if (/^\s*[\w-]+:\s*write\b|write-all/.test(code)) findings.push(finding(GUARD, 'workflow', rel, 'a write permission: CI is read-only', i + 1));
    });
    if (!lines.some((l) => /^permissions:\s*$/.test(l)) && !lines.some((l) => /^permissions:\s*read-all\s*$/.test(l))) findings.push(finding(GUARD, 'workflow', rel, 'no top-level permissions block: the default token is broader than read-only'));
  }

  // 7. recorded settings
  if (pkg.packageManager !== RECORDED.packageManager) findings.push(finding(GUARD, 'recorded', 'package.json', `packageManager must be ${RECORDED.packageManager}`));
  if (pkg.engines?.node !== RECORDED.nodeRange) findings.push(finding(GUARD, 'recorded', 'package.json', `engines.node must be "${RECORDED.nodeRange}"`));
  const nvmrc = existsSync(join(root, '.nvmrc')) ? readFileSync(join(root, '.nvmrc'), 'utf8').trim() : '';
  const [major, minor] = nvmrc.replace(/^v/, '').split('.').map(Number);
  if (!(major === 22 && (minor ?? 0) >= 12)) findings.push(finding(GUARD, 'recorded', '.nvmrc', `.nvmrc "${nvmrc}" is outside engines (${RECORDED.nodeRange})`));
  const npmrc = existsSync(join(root, '.npmrc')) ? readFileSync(join(root, '.npmrc'), 'utf8').split('\n').map((l) => l.trim()) : [];
  for (const line of RECORDED.npmrc) if (!npmrc.includes(line)) findings.push(finding(GUARD, 'recorded', '.npmrc', `.npmrc must contain ${line}`));
  for (const name of workflows) if (!/node-version-file:\s*\.nvmrc/.test(readFileSync(join(workflowDir, name), 'utf8')) && /setup-node/.test(readFileSync(join(workflowDir, name), 'utf8'))) findings.push(finding(GUARD, 'recorded', `.github/workflows/${name}`, 'setup-node must read the version from .nvmrc'));
  // R0.10: only the production branch deploys (no preview runs unreviewed code with keys), in one region (the Hobby plan's limit).
  if (!existsSync(join(root, 'vercel.json'))) findings.push(finding(GUARD, 'recorded', 'vercel.json', 'vercel.json is missing: it holds the branch and region settings of R0.10'));
  else {
    let config;
    try {
      config = JSON.parse(readFileSync(join(root, 'vercel.json'), 'utf8'));
    } catch {
      config = null;
    }
    const enabled = config?.git?.deploymentEnabled;
    const on = typeof enabled === 'object' && enabled !== null ? Object.entries(enabled).filter(([, value]) => value === true).map(([branch]) => branch) : [];
    if (on.length !== 1 || on[0] !== 'main' || enabled['**'] !== false) findings.push(finding(GUARD, 'recorded', 'vercel.json', 'git.deploymentEnabled must enable "main" and nothing else, and disable "**" (preview deployments are off)'));
    if (!Array.isArray(config?.regions) || config.regions.length !== 1) findings.push(finding(GUARD, 'recorded', 'vercel.json', 'regions must name exactly one region (the Hobby plan runs functions in one)'));
  }
  return { findings: sorted(findings) };
}

await runCli(import.meta.url, GUARD, check);
