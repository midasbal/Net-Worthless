// Roadmap R0.9, "each guard fails on a seeded violation and passes on the clean tree": every guard runs on a small throwaway tree
// built to break one rule, and on the real repository. Offline, no git, no network.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { spawnSync } from 'node:child_process';

import { afterEach, describe, expect, it } from 'vitest';

import { ATTRIBUTION } from '@core/constants';

import * as bundle from '../scripts/check/bundle.mjs';
import * as copy from '../scripts/check/copy.mjs';
import * as deps from '../scripts/check/deps.mjs';
import * as docs from '../scripts/check/docs.mjs';
import * as harness from '../scripts/check/harness.mjs';
import { isKeypair, publicKeyOf, decodeBase58 } from '../scripts/check/lib/keys.mjs';
import { format, type Finding } from '../scripts/check/lib/report.mjs';
import { isIgnored, parseIgnoreLine, walk } from '../scripts/check/lib/tree.mjs';
import * as render from '../scripts/check/render.mjs';
import * as secrets from '../scripts/check/secrets.mjs';
import { countValues, readKeys } from '../scripts/check/secrets-values.mjs';
import { scanHistory } from '../scripts/check/secrets-history.mjs';

import { makeTree, removeTrees } from './support/tree';

const REAL = join(__dirname, '..');
afterEach(removeTrees);

const rules = (findings: Finding[]) => findings.map((f) => f.rule).sort();
const ruleSet = (findings: Finding[]) => [...new Set(rules(findings))];

describe('the real repository passes every guard that reads the working tree', () => {
  it.each([
    ['check:docs', () => docs.check(REAL)],
    ['check:copy', () => copy.check(REAL)],
    ['check:render', () => render.check(REAL)],
    ['check:secrets', () => secrets.check(REAL, { scanIgnored: [] })],
    ['check:deps', () => deps.check(REAL)],
    ['check:harness', () => harness.check(REAL)],
  ])('%s', async (_name, run) => {
    const { findings } = await run();
    expect(findings.map(format)).toEqual([]);
  });

  it('check:bundle passes on the build, when there is one (CI runs it after the build; `pnpm check` runs it always)', async () => {
    if (!existsSync(join(REAL, '.next', 'BUILD_ID'))) return;
    const { findings } = await bundle.check(REAL);
    expect(findings.map(format)).toEqual([]);
  });

  it('every guard has its pnpm script, `pnpm check` runs them all, and CI runs the source guards and then the bundle guard after the build', () => {
    const scripts = (JSON.parse(readFileSync(join(REAL, 'package.json'), 'utf8')) as { scripts: Record<string, string> }).scripts;
    for (const name of ['docs', 'copy', 'render', 'secrets', 'deps', 'harness', 'bundle']) expect(scripts[`check:${name}`], name).toBe(`node scripts/check/${name}.mjs`);
    expect(scripts['check']).toBe('node scripts/check/all.mjs');
    expect(scripts['check:source']).toBe('node scripts/check/all.mjs source');
    const all = readFileSync(join(REAL, 'scripts/check/all.mjs'), 'utf8');
    for (const name of ['docs', 'copy', 'render', 'secrets', 'deps', 'harness', 'bundle']) expect(all, name).toContain(`'check:${name}'`);
    const ci = readFileSync(join(REAL, '.github/workflows/ci.yml'), 'utf8');
    const order = ['pnpm check:source', 'pnpm typecheck', 'pnpm lint', 'pnpm test', 'pnpm build', 'pnpm check:bundle'].map((step) => ci.indexOf(`- run: ${step}`));
    expect(order.every((i) => i > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });
});

describe('the working tree: .gitignore without git', () => {
  const ignored = (lines: string[], rel: string, isDir = false) => isIgnored(rel, isDir, lines.map((l) => parseIgnoreLine(l)).filter((r) => r !== null));
  it('follows the rules of our own .gitignore', () => {
    const own = readFileSync(join(REAL, '.gitignore'), 'utf8').split('\n');
    for (const [rel, isDir, expected] of [
      ['node_modules', true, true], ['.next', true, true], ['.raw-capture', true, true], ['src/node_modules', true, false], ['.env', false, true], ['.env.local', false, true], ['.env.example', false, false],
      ['tsconfig.tsbuildinfo', false, true], ['server.pem', false, true], ['.vitest', true, true], ['src/core/money.ts', false, false], ['next-env.d.ts', false, true],
    ] as const) expect(ignored(own, rel, isDir), rel).toBe(expected);
  });

  it('knows anchors, directory-only rules, negation, stars and nested files', () => {
    expect(ignored(['*.log', '!keep.log'], 'a/b.log')).toBe(true);
    expect(ignored(['*.log', '!keep.log'], 'a/keep.log')).toBe(false);
    expect(ignored(['/top'], 'top', true)).toBe(true);
    expect(ignored(['/top'], 'a/top', true)).toBe(false);
    expect(ignored(['cache/'], 'cache', true)).toBe(true);
    expect(ignored(['cache/'], 'cache', false)).toBe(false);
    expect(ignored(['a/**/z'], 'a/b/c/z')).toBe(true);
    expect(ignored(['a/**/z'], 'a/z')).toBe(true);
    expect(ignored(['**/tmp'], 'x/y/tmp', true)).toBe(true);
    expect(ignored(['f?.txt', 'g[0-9].txt'], 'fx.txt')).toBe(true);
    expect(ignored(['f?.txt', 'g[0-9].txt'], 'g7.txt')).toBe(true);
    expect(ignored(['# comment', '', '  '], 'x')).toBe(false);
  });

  it('walks files, skips ignored folders and nested ignores, never enters .git or node_modules, and can enter named ignored folders', () => {
    const root = makeTree({ '.gitignore': 'out/\n', 'a.ts': '', 'out/b.ts': '', '.git/config': '', 'node_modules/x/i.js': '', 'sub/.gitignore': '*.tmp\n', 'sub/c.ts': '', 'sub/d.tmp': '', 'sub/deeper/e.tmp': '' });
    expect(walk(root).map((f) => f.rel)).toEqual(['.gitignore', 'a.ts', 'sub/.gitignore', 'sub/c.ts']);
    expect(walk(root, { scanIgnored: ['out'] }).map((f) => f.rel)).toContain('out/b.ts');
  });
});

describe('check:docs', () => {
  it('flags every Markdown file but the two, in any folder and any case, and planning names as files or folders', async () => {
    const root = makeTree({
      'README.md': '', 'FEEDBACK.md': '', 'notes/plan.md': '', 'src/README.md': '', 'Readme.md': '', 'x/a.MD': '', 'x/b.mdx': '', 'docs/SPEC.txt': '', 'Roadmap.docx': '', 'x/threat_model.pdf': '',
      'BUILD_NOTES': '', 'src/feedback-log.json': '', 'r08_design.txt': '', 'R010_CHECKLIST.pdf': '', 'THREAT-MODEL/inside.txt': '', 'src/spec.test.ts': '', 'src/spectrum.ts': '',
      'node_modules/p/README.md': '', '.gitignore': 'ignored/\n', 'ignored/z.md': '',
    });
    const { findings } = await docs.check(root);
    expect(findings.filter((f) => f.rule === 'markdown').map((f) => f.file)).toEqual(['Readme.md', 'notes/plan.md', 'src/README.md', 'x/a.MD', 'x/b.mdx']);
    expect(findings.filter((f) => f.rule === 'planning-name').map((f) => f.file).sort()).toEqual(['BUILD_NOTES', 'Roadmap.docx', 'THREAT-MODEL', 'docs/SPEC.txt', 'r08_design.txt', 'R010_CHECKLIST.pdf', 'src/feedback-log.json', 'x/threat_model.pdf'].sort());
  });
  it('passes a tree with the two files only', async () => {
    expect((await docs.check(makeTree({ 'README.md': 'x', 'FEEDBACK.md': 'y', 'src/a.ts': '' }))).findings).toEqual([]);
  });
});

describe('check:copy', () => {
  const constants = `export const ATTRIBUTION = { coingecko: { text: '${ATTRIBUTION.coingecko.text}', url: '${ATTRIBUTION.coingecko.url}' }, jupiter: { text: 'Powered by Jupiter', apiLabel: 'Metis' } } as const;\n`;
  const tree = (files: Record<string, string>) => makeTree({ 'src/core/constants.ts': constants, ...files });
  const on = async (files: Record<string, string>) => (await copy.check(tree(files)));
  const DASH = String.fromCharCode(0x2014);
  const EN = String.fromCharCode(0x2013);

  it('flags an em dash anywhere (source, tests, config, README) and an en dash outside a number range', async () => {
    const { findings } = await on({ 'src/a.ts': `// a${DASH}b\n`, 'test/b.test.ts': `x = "c${DASH}d"\n`, 'README.md': `e${DASH}f\n`, 'next.config.mjs': `// g${DASH}h\n`, 'src/ok.ts': `// pages 3${EN}5, $1${EN}$5, 10${EN}12\n`, 'src/bad.ts': `// a ${EN} b\n// x${EN}y\n` });
    expect(findings.filter((f) => f.rule === 'em-dash').map((f) => f.file).sort()).toEqual(['README.md', 'next.config.mjs', 'src/a.ts', 'test/b.test.ts']);
    expect(findings.filter((f) => f.rule === 'en-dash').map((f) => [f.file, f.line])).toEqual([['src/bad.ts', 1], ['src/bad.ts', 2]]);
  });

  it('flags a CoinGecko attribution that is not SPEC\'s, and a CoinGecko link that is not SPEC\'s URL', async () => {
    const { findings } = await on({
      'src/ui/a.tsx': `export const a = <p>Powered by CoinGecko API</p>;\nexport const b = 'powered by Coingecko api';\nexport const c = <a href="https://www.coingecko.com/en/api">${ATTRIBUTION.coingecko.text}</a>;\n`,
      'src/ui/b.tsx': `export const d = <a href="https://www.coingecko.com/en/api/?utm_source=other">x</a>;\n`,
      'src/ui/j.tsx': 'export const j = ATTRIBUTION.jupiter;\n',
    });
    expect(findings.filter((f) => f.rule === 'attribution').map((f) => [f.file, f.line])).toEqual([['src/ui/a.tsx', 1], ['src/ui/a.tsx', 2], ['src/ui/a.tsx', 3], ['src/ui/b.tsx', 1]]);
  });

  it('accepts SPEC\'s attribution line and link exactly', async () => {
    const { findings } = await on({ 'src/ui/a.tsx': `export const a = <a href="${ATTRIBUTION.coingecko.url}">${ATTRIBUTION.coingecko.text}</a>;\nexport const j = ATTRIBUTION.jupiter;\n` });
    expect(findings).toEqual([]);
  });

  it('flags a sentence in the logic folders that is not in src/core/copy, where the words are checked', async () => {
    const { findings } = await on({
      'src/core/a.ts': "export const a = 'Your account is closed.';\n",
      'src/client/b.ts': 'export const b = (n: number) => `${n} accounts were left alone.`;\n',
      'src/server/api/c.ts': "export const c = 'Something went wrong here.';\n",
      'src/core/copy/d.ts': "export const d = 'Your account is closed.';\n",
      // Developer errors start in lower case; an upstream's words to match end like nothing; comments are not strings.
      'src/core/e.ts': "// A sentence in a comment is fine.\nthrow new Error('decimals must be an integer.');\nexport const e = 'Failed to get quotes';\n",
      'test/f.test.ts': "export const f = 'This is only a test.';\n",
    });
    expect(findings.filter((f) => f.rule === 'sentence-outside-copy').map((f) => f.file).sort()).toEqual(['src/client/b.ts', 'src/core/a.ts', 'src/server/api/c.ts']);
  });

  it('in the share card\u2019s wording also flags every word that judges a token; only the tagline keeps its own', async () => {
    const card = ["'This token is dead.'", "'A fake one.'", "'Just junk here.'", "'It was a scam.'", "'It is a rug.'", "'A worthless token.'", "'Net worth, less the worthless.'"];
    const { findings } = await on({ 'src/core/copy/share-card.ts': card.map((text, i) => `export const a${i} = ${text};`).join('\n'), 'src/core/copy/other.ts': "export const h = 'A dead letter office.';\n" });
    expect(findings.filter((f) => f.rule === 'card-word').map((f) => [f.file, f.line])).toEqual([1, 2, 3, 4, 5, 6].map((line) => ['src/core/copy/share-card.ts', line]));
  });

  it('flags a space before a percent sign in copy', async () => {
    const { findings } = await on({ 'src/core/copy/a.ts': 'export const a = (p: string) => `${p} % under`;\nexport const b = \'5 % of it\';\nexport const c = \'96.7% of it\';\n' });
    expect(findings.filter((f) => f.rule === 'percent-space').map((f) => f.line)).toEqual([1, 2]);
  });

  it('flags partnership and endorsement wording and the words SPEC 8.1 forbids, in strings and JSX text only', async () => {
    const { findings } = await on({
      'src/ui/a.tsx': [
        "export const a = 'Our official data partner';", 'export const b = <p>in collaboration with CoinGecko</p>;', "export const c = `Recommended by experts`;", "export const d = 'a scam, a rug, a loss, a taxable gain';",
        "export const e = <p>This token died and was worthless-because it was spam</p>;", '// a comment about a partner and a profit is not copy', "export const fine = 'The spam-heavy example wallet is an example';",
      "export const alsoFine = 'Compare partnered tokens';",
      ].join('\n'),
      'README.md': 'This is not tax, legal or investment advice.\nWe are an official partner.\n',
    });
    const words = (file: string) => findings.filter((f) => f.file === file).map((f) => f.message.match(/"([^"]+)"/)?.[1] ?? '').sort();
    expect(words('src/ui/a.tsx')).toEqual(expect.arrayContaining(['official data partner', 'in collaboration with', 'recommended by', 'scam', 'rug', 'loss', 'taxable', 'gain', 'died', 'worthless-because', 'spam']));
    expect(words('src/ui/a.tsx')).not.toContain('profit');
    expect(findings.filter((f) => f.file === 'src/ui/a.tsx' && f.line !== undefined && f.line >= 7).map((f) => f.line)).toEqual([]);
    expect([...new Set(findings.filter((f) => f.file === 'README.md').map((f) => f.line))]).toEqual([2]);
  });

  it('never scans token names: fixtures and tests are not product copy', async () => {
    const { findings } = await on({ 'test/fixtures/x.json': '{"name":"Official Partner Scam Token"}', 'test/a.test.ts': "const name = 'official partner';" });
    expect(findings).toEqual([]);
  });

  it('names the Jupiter wording as pending until the UI exists, and requires it once components exist', async () => {
    const pending = await on({ 'src/ui/index.ts': 'export {};\n' });
    expect(pending.findings).toEqual([]);
    expect(pending.notes?.join(' ')).toContain('pending until the UI exists');
    const missing = await on({ 'src/ui/panel.tsx': 'export const p = <p>hello</p>;\n' });
    expect(ruleSet(missing.findings)).toEqual(['attribution']);
    const present = await on({ 'src/ui/panel.tsx': 'export const p = <p>{ATTRIBUTION.jupiter.text}</p>;\n' });
    expect(present.findings).toEqual([]);
    const literal = await on({ 'src/ui/panel.tsx': 'export const p = <p>Swap routing by Metis, Powered by Jupiter</p>;\n' });
    expect(literal.findings).toEqual([]);
  });

  it('fails when the constants no longer hold SPEC\'s wording', async () => {
    const { findings } = await copy.check(makeTree({ 'src/core/constants.ts': "export const ATTRIBUTION = { coingecko: { text: 'Powered by CoinGecko', url: 'https://example.com' }, jupiter: { text: 'x' } };\n" }));
    expect(findings.filter((f) => f.file === 'src/core/constants.ts')).toHaveLength(2);
  });
});

const LINK_IMPORT = "import { linkTo } from '@core/links';\n";

describe('check:render', () => {
  const on = async (files: Record<string, string>) => (await render.check(makeTree(files))).findings;
  it.each([
    ['dangerouslySetInnerHTML', 'src/ui/a.tsx', 'export const a = <p dangerouslySetInnerHTML={{ __html: name }} />;', 'html-sink'],
    ['innerHTML', 'src/client/a.ts', 'el.innerHTML = name;', 'html-sink'],
    ['outerHTML', 'src/client/a.ts', 'el.outerHTML = name;', 'html-sink'],
    ['insertAdjacentHTML', 'src/client/a.ts', "el.insertAdjacentHTML('beforeend', name);", 'html-sink'],
    ['document.write', 'src/client/a.ts', 'document.write(name);', 'html-sink'],
    ['srcdoc', 'src/ui/a.tsx', 'export const a = <iframe srcDoc={x} srcdoc={x} />;', 'html-sink'],
    ['a JSX style attribute with an object', 'src/ui/a.tsx', 'export const a = <p style={{ color: c }}>x</p>;', 'inline-style'],
    ['a JSX style attribute with a string', 'src/ui/a.tsx', 'export const a = <p style="color: red">x</p>;', 'inline-style'],
    ['a style prop in createElement', 'src/ui/a.tsx', "export const a = createElement('p', { style: { color: c } });", 'inline-style'],
    ['setAttribute style', 'src/client/a.ts', "el.setAttribute('style', s);", 'inline-style'],
    ['an href from a token field', 'src/ui/a.tsx', 'export const a = <a href={token.url}>x</a>;', 'dynamic-href'],
    ['an href from a template', 'src/ui/a.tsx', 'export const a = <a href={`https://x/${token.symbol}`}>x</a>;', 'dynamic-href'],
    ['an href from a call', 'src/ui/a.tsx', 'export const a = <a href={link(x)}>x</a>;', 'dynamic-href'],
    ['an href from linkTo with one argument', 'src/ui/a.tsx', `${LINK_IMPORT}export const a = <a href={linkTo(token.name)} target="_blank" rel="noopener noreferrer">x</a>;`, 'dynamic-href'],
    ['an href from another function of the same shape', 'src/ui/a.tsx', `${LINK_IMPORT}export const a = <a href={makeLink(kind, target)} target="_blank" rel="noopener noreferrer">x</a>;`, 'dynamic-href'],
    ['linkTo inside a template', 'src/ui/a.tsx', `${LINK_IMPORT}export const a = <a href={\`\${linkTo(kind, target)}/\${token.symbol}\`} target="_blank" rel="noopener noreferrer">x</a>;`, 'dynamic-href'],
    ['linkTo with a token field added', 'src/ui/a.tsx', `${LINK_IMPORT}export const a = <a href={linkTo(kind, target) + token.name} target="_blank" rel="noopener noreferrer">x</a>;`, 'dynamic-href'],
    ['linkTo with an expression argument', 'src/ui/a.tsx', `${LINK_IMPORT}export const a = <a href={linkTo('coin', token.name.toLowerCase())} target="_blank" rel="noopener noreferrer">x</a>;`, 'dynamic-href'],
    ['a linkTo that is not core\'s', 'src/ui/a.tsx', "const linkTo = (k, t) => t;\nexport const a = <a href={linkTo(kind, target)} target=\"_blank\" rel=\"noopener noreferrer\">x</a>;", 'link-source'],
    ['a link from linkTo that opens in the same tab', 'src/ui/a.tsx', `${LINK_IMPORT}export const a = <a href={linkTo(kind, target)} rel="noopener noreferrer">x</a>;`, 'link-attributes'],
    ['a link from linkTo without noreferrer', 'src/ui/a.tsx', `${LINK_IMPORT}export const a = <a href={linkTo(kind, target)} target="_blank" rel="noopener">x</a>;`, 'link-attributes'],
    ['a link from linkTo without rel', 'src/ui/a.tsx', `${LINK_IMPORT}export const a = <a target="_blank" href={linkTo(kind, target)}>x</a>;`, 'link-attributes'],
    ['an autolinking library', 'src/ui/a.tsx', "import Linkify from 'react-linkify';", 'autolink'],
  ])('flags %s', async (_name, file, code, rule) => {
    expect(ruleSet(await on({ [file]: `${code}\n` }))).toEqual([rule]);
  });

  it('accepts a link from linkTo that opens in a new tab with rel="noopener noreferrer", however its tag is laid out', async () => {
    const findings = await on({
      'src/ui/a.tsx': `${LINK_IMPORT}export const a = <a href={linkTo(fact.link.kind, fact.link.target)} target="_blank" rel="noopener noreferrer">{fact.link.label}</a>;\nexport const b = (\n  <a\n    className="x"\n    onClick={() => track(fact)}\n    href={linkTo('coin', fact.link?.target)}\n    rel="noreferrer noopener"\n    target="_blank"\n  >\n    {label}\n  </a>\n);\n`,
    });
    expect(findings).toEqual([]);
  });

  it('accepts text children, literal hrefs, named constant hrefs, CSSOM styling in scripts, and the same words in comments, tests and strings of other kinds', async () => {
    const findings = await on({
      'src/ui/a.tsx': 'export const a = <p className="x">{name}</p>;\nexport const b = <a href="https://example.org">x</a>;\nexport const c = <a href={ATTRIBUTION.coingecko.url}>x</a>;\nexport const d = <a href={SOME_URL}>x</a>;\n',
      'src/client/a.ts': "// el.innerHTML = x is banned; document.write too\nconst style = { color: 'red' };\nel.style.setProperty('--w', w);\nconst text = 'dangerouslySetInnerHTML is a React prop';\nexport { style, text };\n",
      'test/a.test.tsx': 'export const t = <p dangerouslySetInnerHTML={{ __html: x }} style={{}} />;\n',
    });
    expect(findings.map((f) => `${f.file}:${f.line} ${f.rule}`)).toEqual(['src/client/a.ts:4 html-sink']);
  });
});

describe('check:secrets', () => {
  // Built at run time from parts, so that this file holds nothing a secret scan would flag.
  const digits = '4815162342';
  const longKey = `a1b2${digits}c3d4e5f6g7h8`;
  const uuid = ['0a1b2c3d', '4e5f', '6a7b', '8c9d', '0e1f2a3b4c5d'].join('-');
  const vector = (() => {
    const text = readFileSync(join(REAL, 'test/support/signing.ts'), 'utf8');
    const seed = /one:\s*\{\s*seed:\s*'([0-9a-f]{64})',\s*publicKey:\s*'([0-9a-f]{64})'/.exec(text);
    return { seed: seed?.[1] ?? '', publicKey: seed?.[2] ?? '', text };
  })();
  const keypairBytes = [...Buffer.from(vector.seed + vector.publicKey, 'hex')];
  const base58 = (bytes: number[]) => {
    const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
    let n = BigInt(`0x${Buffer.from(bytes).toString('hex')}`);
    let out = '';
    while (n > 0n) {
      out = alphabet[Number(n % 58n)] + out;
      n /= 58n;
    }
    return '1'.repeat(bytes.findIndex((b) => b !== 0)) + out;
  };
  const on = async (files: Record<string, string>) => (await secrets.check(makeTree(files), { scanIgnored: [] })).findings;
  const flagged = async (files: Record<string, string>) => ruleSet(await on(files));

  it('the test vector read from signing.ts is a keypair by the guard\'s own test, and a signature-shaped value is not', () => {
    expect(isKeypair(Uint8Array.from(keypairBytes))).toBe(true);
    expect(Buffer.from(publicKeyOf(Uint8Array.from(keypairBytes.slice(0, 32)))).toString('hex')).toBe(vector.publicKey);
    expect(isKeypair(Uint8Array.from(Array.from({ length: 64 }, (_, i) => i)))).toBe(false);
    expect(decodeBase58(base58(keypairBytes))).toEqual(Uint8Array.from(keypairBytes));
  });

  it.each([
    ['a key in a URL', () => ({ 'src/a.ts': `const u = 'https://x.example/?api-key=${longKey}';` }), 'api-key-url'],
    ['a key header', () => ({ 'src/a.ts': `headers: { 'x-api-key': '${longKey}' }` }), 'key-header'],
    ['a CoinGecko key header', () => ({ 'src/a.ts': `headers: { 'x-cg-pro-api-key': "${longKey}" }` }), 'key-header'],
    ['a provider variable with a literal', () => ({ 'scripts/run.sh.txt': `HELIUS_API_KEY=${longKey}\n`, 'src/b.ts': `const e = { COINGECKO_API_KEY: '${longKey}' };` }), 'key-assignment'],
    ['a CoinGecko key shape', () => ({ 'src/a.ts': `const k = 'CG-${longKey}';` }), 'coingecko-key'],
    ['a UUID next to a provider name', () => ({ 'src/a.ts': `const helius = '${uuid}';\nconst jupiterKey = "${uuid}";` }), 'uuid-key'],
    ['a keypair as a JSON array', () => ({ 'keys.txt': `[${keypairBytes.join(',')}]` }), 'keypair-json'],
    ['a keypair as Base58', () => ({ 'src/a.ts': `const k = '${base58(keypairBytes)}';` }), 'keypair-base58'],
    ['a keypair as hex', () => ({ 'src/a.ts': `const k = '${vector.seed + vector.publicKey}';` }), 'keypair-hex'],
    ['a seed assigned to a secret name', () => ({ 'src/a.ts': `const seed = '${vector.seed}';` }), 'seed-assignment'],
    ['a PEM private key', () => ({ 'src/a.txt': `-----BEGIN ${'PRIVATE'} KEY-----\nabc\n` }), 'pem'],
    ['an environment file', () => ({ '.env': 'A=1', 'src/.env.local': 'A=1' }), 'env-file'],
    ['a keypair folder and file names', () => ({ '.keypairs/demo.json': '{}', 'id.json': '{}', 'wallet-keypair.json': '{}', 'server.pem': '', 'secrets.json': '{}' }), 'key-file'],
  ])('flags %s', async (_name, files, rule) => {
    expect(await flagged(files())).toEqual([rule]);
  });

  it('does not flag what only looks similar: fake keys, a 64-number array that is not a keypair, a signature, a UUID by itself, .env.example, placeholders', async () => {
    const notKeypair = base58(Array.from({ length: 64 }, (_, i) => i + 1));
    expect(
      await flagged({
        'src/a.ts': `const t = { COINGECKO_API_KEY: 'k1', HELIUS_API_KEY: 'test-helius-key-not-real' };\nconst u = 'https://x/?api-key=\${key}';\nconst a = 'x-api-key';\nconst id = { id: '${uuid}' };\nconst s = '${notKeypair}';\n`,
        'src/b.json': `[${Array.from({ length: 64 }, (_, i) => i).join(',')}]`,
        'src/c.ts': `const placeholder = 'HELIUS_API_KEY=not-used-in-this-check-12345678';\nprocess.env['HELIUS_API_KEY'];\n`,
        '.env.example': 'HELIUS_API_KEY=\n',
        'src/d.ts': `const publicKey = '${vector.publicKey}';\n`,
      }),
    ).toEqual([]);
  });

  it('honours the named allowlist: the published RFC 8032 seeds in signing.ts only, by exact value', async () => {
    expect(await on({ 'test/support/signing.ts': vector.text })).toEqual([]);
    expect(await flagged({ 'src/other.ts': `const seed = '${vector.seed}';` })).toEqual(['seed-assignment']);
    const changed = vector.text.replace(vector.seed, vector.seed.replace(/^./, (c) => (c === '0' ? '1' : '0')));
    expect(await flagged({ 'test/support/signing.ts': changed })).toEqual(['seed-assignment']);
  });

  it('prints the file, the line and the rule, never the matched text', async () => {
    const findings = await on({ 'src/a.ts': `\n\nconst u = 'https://x.example/?api-key=${longKey}';\nconst seed = '${vector.seed}';\nconst k = '${base58(keypairBytes)}';\n` });
    expect(findings.map((f) => [f.file, f.line, f.rule])).toEqual([['src/a.ts', 3, 'api-key-url'], ['src/a.ts', 4, 'seed-assignment'], ['src/a.ts', 5, 'keypair-base58']]);
    const text = JSON.stringify(findings) + findings.map(format).join('\n');
    for (const hidden of [longKey, vector.seed, base58(keypairBytes), vector.publicKey]) expect(text).not.toContain(hidden);
  });

  it('enters the ignored folders it is told to (the build output and the capture buffer), and not the others', async () => {
    const root = makeTree({ '.gitignore': '.next/\n.raw-capture/\nother/\n', '.next/static/a.js': `fetch("https://x/?api-key=${longKey}")`, '.raw-capture/n.txt': `CG-${longKey}`, 'other/z.txt': `CG-${longKey}` });
    const found = (await secrets.check(root)).findings.map((f) => f.file).sort();
    expect(found).toEqual(['.next/static/a.js', '.raw-capture/n.txt']);
  });
});

describe('check:secrets --values: the builder\'s mode, here only against a fake .env in a temporary folder', () => {
  const CG = 'fake-cg-value-0001';
  const HE = 'fake-he-value-0002';
  const DECOY = 'decoy-never-read-0003';
  const script = join(REAL, 'scripts/check/secrets.mjs');
  // The tree is `<outer>/repo`; the .env sits beside it as /root/long-tail/.env sits beside the repository.
  const outer = (tree: Record<string, string>, env: string | null) => {
    const base = makeTree({ ...Object.fromEntries(Object.entries(tree).map(([k, v]) => [`repo/${k}`, v])), ...(env === null ? { 'repo/.keep': '' } : { '.env': env }) });
    return { base, root: join(base, 'repo'), envFile: join(base, '.env') };
  };
  const ENV = `# comment\nCOINGECKO_API_KEY=${CG}\nexport HELIUS_API_KEY="${HE}"\nJUPITER_API_KEY=\nOTHER_SECRET=${DECOY}\n`;
  const run = (args: string[], input = '') => spawnSync(process.execPath, [script, '--values', ...args], { input, encoding: 'utf8', timeout: 30_000 });

  it('reads only the three names, and only non-empty values', () => {
    expect(readKeys(ENV)).toEqual({ COINGECKO_API_KEY: CG, HELIUS_API_KEY: HE });
    expect(readKeys('OTHER_SECRET=x\nHELIUS_API_KEY=\n')).toEqual({});
  });

  it('counts each value in the tree (build output and capture buffer included) and in text on stdin, and nothing else', () => {
    const { root, envFile } = outer({ '.gitignore': '.next/\n', 'src/a.ts': `const a = '${CG}'; const b = '${CG}';`, '.next/x.js': `"${HE}"`, 'src/d.ts': `const d = '${DECOY}';` }, ENV);
    expect(countValues({ root, envFile })).toEqual([{ name: 'COINGECKO_API_KEY', count: 2 }, { name: 'HELIUS_API_KEY', count: 1 }, { name: 'JUPITER_API_KEY', skipped: true }]);
    expect(countValues({ root, envFile, stdinText: `+${HE}\n+${HE}` })[1]).toEqual({ name: 'HELIUS_API_KEY', count: 3 });
  });

  it('prints `NAME: count` lines and nothing else (no value, no length, no place), and fails when a count is above 0', () => {
    const { root, envFile } = outer({ 'src/a.ts': `const a = '${CG}';` }, ENV);
    const found = run(['--root', root, '--env', envFile], `+${HE}\n`);
    expect([found.status, found.stdout]).toEqual([1, 'COINGECKO_API_KEY: 1\nHELIUS_API_KEY: 1\nJUPITER_API_KEY: not set\n']);
    for (const hidden of [CG, HE, DECOY, 'src/a.ts', String(CG.length), String(HE.length)]) expect(found.stdout + found.stderr, hidden).not.toContain(hidden);
    const clean = outer({ 'src/a.ts': 'const a = 1;' }, ENV);
    const none = run(['--root', clean.root, '--env', clean.envFile]);
    expect([none.status, none.stdout]).toEqual([0, 'COINGECKO_API_KEY: 0\nHELIUS_API_KEY: 0\nJUPITER_API_KEY: not set\n']);
  });

  it('is skipped where there is no .env (CI, a fresh clone): it says so and exits 0', () => {
    const { root, envFile } = outer({ 'src/a.ts': 'x' }, null);
    const skipped = run(['--root', root, '--env', envFile]);
    expect([skipped.status, skipped.stdout]).toEqual([0, 'check:secrets --values: skipped (no .env file here; this mode is for the builder)\n']);
  });

  it('does not search the env file itself', () => {
    const { root, envFile } = outer({ 'src/a.ts': 'x' }, ENV);
    expect(countValues({ root: join(root, '..'), envFile })[0]).toEqual({ name: 'COINGECKO_API_KEY', count: 0 });
  });
});

describe('the pre-publication history scan (R0.10, GAP-14): the same patterns over every commit', () => {
  const key = `a1b2${'4815162342'}c3d4e5f6g7h8`;
  async function* lines(text: string) {
    for (const line of text.split('\n')) yield line;
  }
  const hash = (c: string) => c.repeat(40);

  it('reports the commit, the file and the rule for added lines only, and never the matched text', async () => {
    const log = [
      `commit ${hash('a')}`, 'diff --git a/src/a.ts b/src/a.ts', '--- a/src/a.ts', '+++ b/src/a.ts', '@@ -0,0 +1 @@', `+const u = 'https://x.example/?api-key=${key}';`,
      `commit ${hash('b')}`, 'diff --git a/src/a.ts b/src/a.ts', '--- a/src/a.ts', '+++ b/src/a.ts', '@@ -1 +0,0 @@', `-const u = 'https://x.example/?api-key=${key}';`, '+const u = process.env.X;',
      `commit ${hash('c')}`, 'diff --git a/.env b/.env', '--- /dev/null', '+++ b/.env', '+A=1',
    ].join('\n');
    const found = await scanHistory(lines(log));
    expect(found).toEqual([
      { commit: 'a'.repeat(12), file: 'src/a.ts', rule: 'api-key-url' },
      { commit: 'c'.repeat(12), file: '.env', rule: 'env-file' },
    ]);
    expect(JSON.stringify(found)).not.toContain(key);
  });

  it('finds a keypair spread over many added lines (a pretty-printed JSON array), and honours the allowlist', async () => {
    const text = readFileSync(join(REAL, 'test/support/signing.ts'), 'utf8');
    const seed = /seed:\s*'([0-9a-f]{64})'/.exec(text)?.[1] ?? '';
    const pub = /publicKey:\s*'([0-9a-f]{64})'/.exec(text)?.[1] ?? '';
    const bytes = [...Buffer.from(seed + pub, 'hex')];
    const array = ['[', ...bytes.map((b, i) => `  ${b}${i < 63 ? ',' : ''}`), ']'].map((l) => `+${l}`);
    const log = [`commit ${hash('d')}`, 'diff --git a/id b/id', '+++ b/id', ...array, `commit ${hash('e')}`, 'diff --git a/test/support/signing.ts b/test/support/signing.ts', '+++ b/test/support/signing.ts', ...text.split('\n').map((l) => `+${l}`)].join('\n');
    expect(await scanHistory(lines(log))).toEqual([{ commit: 'd'.repeat(12), file: 'id', rule: 'keypair-json' }]);
  });
});

describe('check:deps', () => {
  const SHA = '3d3c42e5aac5ba805825da76410c181273ba90b1';
  const pkg = (over: Record<string, unknown> = {}) =>
    JSON.stringify({ name: 'x', private: true, packageManager: deps.RECORDED.packageManager, engines: { node: deps.RECORDED.nodeRange }, scripts: { lint: 'eslint .' }, dependencies: { left: '1.0.0' }, devDependencies: { eslint: '9.0.0' }, ...over });
  const lock = (left = '1.0.0', extra = '') => `lockfileVersion: '9.0'\n\nimporters:\n\n  .:\n    dependencies:\n      left:\n        specifier: ${left}\n        version: ${left}\n    devDependencies:\n      eslint:\n        specifier: 9.0.0\n        version: 9.0.0\n${extra}\npackages:\n\n  left@1.0.0:\n    resolution: {integrity: x}\n`;
  const workflow = (uses = `actions/checkout@${SHA}`, extra = '') => `name: CI\non: [push]\npermissions:\n  contents: read\njobs:\n  a:\n    runs-on: ubuntu-24.04\n    steps:\n      - uses: ${uses}\n      - uses: actions/setup-node@${SHA}\n        with:\n          node-version-file: .nvmrc\n${extra}`;
  const base = (): Record<string, string> => ({
    'package.json': pkg(),
    'pnpm-lock.yaml': lock(),
    'pnpm-workspace.yaml': 'strictDepBuilds: true\nallowBuilds: {}\n',
    '.nvmrc': '22.23.3\n',
    '.npmrc': 'save-exact=true\nengine-strict=true\n',
    'src/a.ts': "import left from 'left';\nexport { left };\n",
    'vercel.json': '{"git":{"deploymentEnabled":{"main":true,"**":false}},"regions":["iad1"]}',
    '.github/workflows/ci.yml': workflow(),
    'node_modules/left/package.json': '{"name":"left","version":"1.0.0","license":"MIT"}',
    'node_modules/eslint/package.json': '{"name":"eslint","version":"9.0.0","license":"MIT","bin":{"eslint":"bin/eslint.js"}}',
    'node_modules/.pnpm/left@1.0.0/node_modules/left/package.json': '{"name":"left","license":"MIT"}',
    '.gitignore': 'node_modules\n',
  });
  const on = async (over: Record<string, string>) => (await deps.check(makeTree({ ...base(), ...over }))).findings;
  const byRule = (findings: Finding[]) => findings.map((f) => `${f.rule}: ${f.message}`);

  it('the clean tree passes', async () => {
    expect(byRule(await on({}))).toEqual([]);
  });

  it('flags every dependency that is not one exact version', async () => {
    const findings = await on({ 'package.json': pkg({ dependencies: { left: '^1.0.0', a: '~1', b: 'latest', c: 'workspace:*', d: 'github:o/r', e: '>=1.0.0' }, pnpm: { overrides: { z: '^2.0.0' } } }) });
    expect(findings.filter((f) => f.rule === 'pin')).toHaveLength(7);
  });

  it('flags a dependency nothing uses, and does not flag peers, binaries or the named pinned transitive', async () => {
    const findings = await on({ 'package.json': pkg({ dependencies: { left: '1.0.0', unused: '1.0.0' } }), 'pnpm-lock.yaml': lock('1.0.0', '').replace('    devDependencies:', '      unused:\n        specifier: 1.0.0\n        version: 1.0.0\n    devDependencies:') });
    expect(byRule(findings.filter((f) => f.rule === 'unused'))).toEqual(['unused: "unused" is unused: no import, no script binary and no peer requirement']);
    const peer = await on({ 'package.json': pkg({ dependencies: { left: '1.0.0', 'react-dom': '1.0.0', react: '1.0.0' } }), 'src/a.ts': "import left from 'left';\nimport 'react';\nexport { left };\n", 'node_modules/react/package.json': '{"name":"react","license":"MIT","peerDependencies":{}}', 'node_modules/left/package.json': '{"name":"left","license":"MIT","peerDependencies":{"react-dom":"*"}}', 'pnpm-lock.yaml': lock().replace('    devDependencies:', '      react:\n        specifier: 1.0.0\n        version: 1.0.0\n      react-dom:\n        specifier: 1.0.0\n        version: 1.0.0\n    devDependencies:') });
    expect(byRule(peer.filter((f) => f.rule === 'unused'))).toEqual([]);
    const types = await on({ 'package.json': pkg({ devDependencies: { eslint: '9.0.0', '@types/node': '1.0.0', '@types/left': '1.0.0', '@types/stray': '1.0.0' } }), 'tsconfig.json': '{"compilerOptions":{"types":["node"]}}', 'pnpm-lock.yaml': lock().replace('    devDependencies:', '    devDependencies:\n      \'@types/node\':\n        specifier: 1.0.0\n        version: 1.0.0\n      \'@types/left\':\n        specifier: 1.0.0\n        version: 1.0.0\n      \'@types/stray\':\n        specifier: 1.0.0\n        version: 1.0.0') });
    expect(byRule(types.filter((f) => f.rule === 'unused'))).toEqual(['unused: "@types/stray" is unused: nothing imports "stray" and tsconfig lists no such type']);
  });

  it('flags a lockfile that disagrees with package.json: a different specifier, a missing entry, an extra entry', async () => {
    expect(byRule((await on({ 'pnpm-lock.yaml': lock('1.0.1') })).filter((f) => f.rule === 'lockfile'))).toEqual(['lockfile: "left": the lockfile says 1.0.1, package.json says 1.0.0']);
    const missing = lock().replace('      left:\n        specifier: 1.0.0\n        version: 1.0.0\n', '');
    expect(byRule((await on({ 'pnpm-lock.yaml': missing })).filter((f) => f.rule === 'lockfile'))).toEqual(['lockfile: "left" is in package.json and not in the lockfile']);
    const extra = lock().replace('    devDependencies:', '      ghost:\n        specifier: 1.0.0\n        version: 1.0.0\n    devDependencies:');
    expect(byRule((await on({ 'pnpm-lock.yaml': extra })).filter((f) => f.rule === 'lockfile'))).toEqual(['lockfile: "ghost" is in the lockfile and not in package.json']);
    const none = await deps.check(makeTree({ ...base(), 'pnpm-lock.yaml': '' }));
    expect(none.findings.some((f) => f.rule === 'lockfile')).toBe(true);
  });

  it('checks the licence of every installed package against the allowlist, with SPDX expressions and named exceptions', async () => {
    const add = (name: string, licence: string) => ({ [`node_modules/.pnpm/${name.replace('/', '+')}@1.0.0/node_modules/${name}/package.json`]: JSON.stringify({ name, license: licence }) });
    const findings = await on({ ...add('gpl', 'GPL-3.0-only'), ...add('dual', '(MIT OR GPL-3.0)'), ...add('both', '(MIT AND GPL-3.0)'), ...add('legacy', 'SEE LICENSE IN x'), ...add('@img/sharp-libvips-linux-x64', 'LGPL-3.0-or-later'), ...add('lightningcss', 'MPL-2.0'), ...add('@img/sharp-libvips-linux-x64b', 'GPL-3.0'), ...add('mpl-other', 'MPL-2.0') });
    expect(findings.filter((f) => f.rule === 'licence').map((f) => f.message.split(' ')[0]).sort()).toEqual(['@img/sharp-libvips-linux-x64b', 'both', 'gpl', 'legacy', 'mpl-other']);
    expect(deps.licenceAllowed('MIT OR (GPL-3.0 AND MIT)', deps.LICENSE_ALLOWLIST)).toBe(true);
    expect(deps.licenceAllowed('GPL-3.0', deps.LICENSE_ALLOWLIST)).toBe(false);
  });

  it('asks for installed dependencies instead of passing without checking licences', async () => {
    const files = base();
    delete files['node_modules/.pnpm/left@1.0.0/node_modules/left/package.json'];
    const root = makeTree({ ...files, '.gitignore': '' });
    expect((await deps.check(root)).findings.map((f) => f.rule)).toContain('licence');
  });

  it('flags install scripts allowed, and the pnpm settings that guard them', async () => {
    expect(ruleSet(await on({ 'pnpm-workspace.yaml': 'strictDepBuilds: true\nallowBuilds:\n  esbuild: true\n' }))).toEqual(['install-scripts']);
    expect(ruleSet(await on({ 'pnpm-workspace.yaml': 'allowBuilds: {}\n' }))).toEqual(['install-scripts']);
  });

  it('flags a GitHub Action that is not pinned by a full SHA, and a workflow that is not read-only, offline and plain', async () => {
    for (const uses of ['actions/checkout@v4', 'actions/checkout@main', `actions/checkout@${SHA.slice(0, 12)}`, 'actions/checkout', `docker://alpine:3`, 'owner/repo/.github/workflows/x.yml@v1']) {
      expect(ruleSet(await on({ '.github/workflows/ci.yml': workflow(uses) })), uses).toEqual(['action-pin']);
    }
    expect(ruleSet(await on({ '.github/workflows/ci.yml': workflow('./.github/actions/local') }))).toEqual([]);
    const bad = await on({ '.github/workflows/ci.yml': workflow().replace('permissions:\n  contents: read\n', '').replace('on: [push]', 'on: [pull_request_target]') + '      - run: echo ${{ secrets.TOKEN }}\n' });
    expect(byRule(bad.filter((f) => f.rule === 'workflow')).length).toBe(3);
    expect(ruleSet(await on({ '.github/workflows/ci.yml': workflow().replace('contents: read', 'contents: write') }))).toEqual(['workflow']);
    expect(ruleSet(await on({ '.github/workflows/ci.yml': workflow().replace('node-version-file: .nvmrc', 'node-version: 22') }))).toEqual(['recorded']);
  });

  it('flags engines, packageManager, .nvmrc and .npmrc that differ from what R0.1 recorded', async () => {
    expect(ruleSet(await on({ 'package.json': pkg({ packageManager: 'pnpm@12.0.0' }) }))).toEqual(['recorded']);
    expect(ruleSet(await on({ 'package.json': pkg({ engines: { node: '>=20' } }) }))).toEqual(['recorded']);
    expect(ruleSet(await on({ '.nvmrc': '20.1.0\n' }))).toEqual(['recorded']);
    expect(ruleSet(await on({ '.nvmrc': '23.0.0\n' }))).toEqual(['recorded']);
    expect(ruleSet(await on({ '.npmrc': 'save-exact=true\n' }))).toEqual(['recorded']);
  });

  it('flags a vercel.json that lets another branch deploy, or spreads over regions, or is missing or unreadable', async () => {
    const config = (git: unknown, regions: unknown = ['iad1']) => JSON.stringify({ git: { deploymentEnabled: git }, regions });
    for (const [name, text] of [
      ['a preview branch pattern', config({ main: true, 'preview-*': true, '**': false })],
      ['no catch-all off', config({ main: true })],
      ['main off', config({ main: false, '**': false })],
      ['all on', config(true)],
      ['two regions', config({ main: true, '**': false }, ['iad1', 'sfo1'])],
      ['no region', config({ main: true, '**': false }, null)],
      ['not JSON', '{'],
    ] as const) expect(ruleSet(await on({ 'vercel.json': text })), name).toEqual(['recorded']);
    const files = base();
    delete files['vercel.json'];
    expect((await deps.check(makeTree(files))).findings.map((f) => f.file)).toContain('vercel.json');
  });

  it('reads the importer section of a real-shaped lockfile', () => {
    const text = readFileSync(join(REAL, 'pnpm-lock.yaml'), 'utf8');
    const importer = deps.lockImporter(text);
    expect(importer.dependencies?.['next']?.specifier).toBe('16.5.0');
    expect(importer.dependencies?.['@solana/kit']?.specifier).toBe('8.6.0');
    expect(Object.keys(importer.devDependencies ?? {})).toContain('vitest');
  });
});

describe('check:bundle', () => {
  const page = (route: string, files: string[], client: string[] = []) => ({
    [`.next/server/app/${route}/build-manifest.json`]: JSON.stringify({ rootMainFiles: files, pagesChunkGroupBootstrapParams: {} }),
    [`.next/server/app/${route === 'page' ? '' : route.replace(/page$/, '')}page_client-reference-manifest.js`]: `const s = [${client.map((c) => `"/_next/${c}"`).join(',')}];`,
  });
  const build = (chunks: Record<string, string>, extra: Record<string, string> = {}) => ({
    '.next/BUILD_ID': 'x',
    '.next/app-path-routes-manifest.json': JSON.stringify({ '/page': '/' }),
    ...page('page', Object.keys(chunks).map((c) => `static/chunks/${c}`)),
    ...Object.fromEntries(Object.entries(chunks).map(([name, text]) => [`.next/static/chunks/${name}`, text])),
    ...extra,
  });
  const on = async (files: Record<string, string>, options = {}) => (await bundle.check(makeTree(files), options));
  const built = (strings: string[]) => `(self.TURBOPACK=[]).push(${JSON.stringify(strings.join(' '))});`;

  it.each([
    ['the test-only signer', 'import x from "test/live/test-wallet-signer"'],
    ['the keypair folder', '/root/long-tail/tools/seed/.keypairs/test-wallet.json'],
    ['the seed tool', 'tools/seed/seed.mjs'],
    ['the seeded wallet', 'HFMsAo7e8euZUpPr2bRPYj1GRwictFXoQUzQHVSZqcvX'],
    ['a published test seed', '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60'],
    ['a wallet test double', 'walletDouble wallet-double'],
    ['the build machine path', '/root/long-tail/Net-Worthless/src/x.ts'],
  ])('refuses %s anywhere in the build output, server files and source maps included (R6.1)', async (_name, text) => {
    for (const where of ['.next/static/chunks/a.js', '.next/server/chunks/ssr/b.js', '.next/server/chunks/b.js.map', '.next/server/app/page_client-reference-manifest.js']) {
      const { findings } = await on(build({ 'a.js': built(['hello']) }, { [where]: `/* ${text} */` }));
      expect(findings.map((f) => f.rule), where).toContain(where.includes('/root') || text.startsWith('/root/long-tail/Net') ? 'build-path' : 'test-only');
    }
  });

  // The one exception (15 Dec 2026): the seeded wallet is an example chip, so its address is there as that entry and nowhere else.
  const SEEDED = 'HFMsAo7e8euZUpPr2bRPYj1GRwictFXoQUzQHVSZqcvX';
  const OUTPUT = ['.next/static/chunks/a.js', '.next/server/chunks/ssr/b.js', '.next/server/chunks/b.js.map', '.next/server/app/page_client-reference-manifest.js'];
  const where = async (text: string, file: string) => (await on(build({ 'a.js': built(['hello']) }, { [file]: text }))).findings.map((f) => f.rule);

  it.each([
    ['minified', `let c=[{id:"demo",address:"${SEEDED}",label:b.demo}];`],
    ['as written, in a source map', JSON.stringify({ sourcesContent: [`export const EXAMPLE_WALLETS = [\n  { id: 'demo', address: '${SEEDED}', label: x },`] })],
    ['twice in one file', `[{id:"demo",address:"${SEEDED}"}];[{id:'demo',address:'${SEEDED}'}]`],
  ])('lets the seeded wallet in as its example entry, %s', async (_name, text) => {
    for (const file of OUTPUT) expect(await where(text, file), file).toEqual([]);
  });

  it.each([
    ['on its own', `const owner="${SEEDED}";`],
    ['under another id', `{id:"test",address:"${SEEDED}"}`],
    ['under another property', `{id:"demo",owner:"${SEEDED}"}`],
    ['with something between the pair', `{id:"demo",label:"x",address:"${SEEDED}"}`],
    ['with mismatched quotes', `{id:"demo',address:"${SEEDED}"}`],
    ['with more after the address', `{id:"demo",address:"${SEEDED}x"}`],
    ['a second time beside the entry', `[{id:"demo",address:"${SEEDED}"}];const again="${SEEDED}";`],
    ['as a property name ending in id', `{uid:"demo",address:"${SEEDED}"}`],
  ])('still refuses the address %s', async (_name, text) => {
    for (const file of OUTPUT) expect(await where(text, file), file).toContain('test-only');
  });

  it('the entry sets nothing else aside: the signer, the keypair folder and the seed tool beside it still fail', async () => {
    const entry = `{id:"demo",address:"${SEEDED}"}`;
    for (const other of ['test-wallet-signer', 'test-wallet.json', '.keypairs', 'tools/seed', 'wallet-double']) {
      expect(await where(`${entry};"${other}"`, '.next/static/chunks/a.js'), other).toContain('test-only');
    }
  });

  it('a server file may name the Helius origin and the key variables: it is the part that calls Helius', async () => {
    const { findings } = await on(build({ 'a.js': built(['hello']) }, { '.next/server/chunks/ssr/helius.js': 'const o = "https://mainnet.helius-rpc.com"; process.env.HELIUS_API_KEY' }));
    expect(findings).toEqual([]);
  });

  it('counts the client code a page\u2019s manifest names through prefix variables, as Next writes it (p0+"name.js")', async () => {
    const manifest = 'const p0 = "/_next/static/chunks/", p1 = "server/chunks/ssr/", p2 = "static/chunks/";\nconst s = [p0+"root.js",p1+"ssr.js",p0+"page.js",p2+"root.js",p2+"page.js",p2+"styles.css"];';
    const files = build({ 'root.js': built(['hello']) }, { '.next/static/chunks/page.js': built([Array.from({ length: 4000 }, (_, i) => `v${i * 7919}`).join()]), '.next/server/app/page_client-reference-manifest.js': manifest });
    const next = join(makeTree(files), '.next');
    expect(bundle.pageChunks(next, '/page')).toEqual(['static/chunks/page.js', 'static/chunks/root.js']);
    // Its size counts against the budget, which it did not while its name was missed.
    const budget = join(makeTree({ 'b.json': JSON.stringify({ gzipBytesPerPage: 1000 }) }), 'b.json');
    expect((await on(files, { budgetFile: budget })).findings.map((f) => f.rule)).toContain('budget');
  });

  it('says so when a manifest joins paths it cannot read, rather than counting short', async () => {
    const { findings } = await on(build({ 'a.js': built(['hello']) }, { '.next/server/app/page_client-reference-manifest.js': 'const s = [q9+"page.js"];' }));
    expect(findings.map((f) => f.rule)).toContain('manifest-unread');
  });

  it('passes a clean client bundle and reports the size of each page', async () => {
    const { findings, notes } = await on(build({ 'a.js': built(['hello']) }));
    expect(findings).toEqual([]);
    expect(notes?.[0]).toMatch(/^\/\s+first-load JS [\d.]+ KB gzip in 1 files/);
  });

  it.each([
    ['the server-only package', 'This module cannot be imported from a Client Component module', 'server-module'],
    ['a server module path', 'project/src/server/clients/helius.ts', 'server-module'],
    ['a key variable name', 'HELIUS_API_KEY', 'key-name'],
    ['another key variable name', 'COINGECKO_API_KEY', 'key-name'],
    ['the Helius origin', 'https://mainnet.helius-rpc.com', 'origin'],
    ['the CoinGecko Pro origin', 'https://pro-api.coingecko.com', 'origin'],
    ['the CoinGecko key header', 'x-cg-pro-api-key', 'key-header'],
    ['a Jupiter key header', 'x-api-key', 'key-header'],
    ['a key in a URL', '?api-key=', 'key-url'],
    ['the full build of zod', 'class ZodRealError', 'full-zod'],
  ])('flags %s in a client file', async (_name, text, rule) => {
    expect(ruleSet((await on(build({ 'a.js': built([text]) }))).findings)).toEqual([rule]);
  });

  it('flags source maps and a second copy of big.js, and allows one copy', async () => {
    expect(ruleSet((await on(build({ 'a.js': built(['x']) }, { '.next/static/chunks/a.js.map': '{}' }))).findings)).toEqual(['source-map']);
    expect(ruleSet((await on(build({ 'a.js': built(['[big.js] Invalid number']), 'b.js': built(['[big.js] Invalid number']) }))).findings)).toEqual(['big-js']);
    expect((await on(build({ 'a.js': built(['[big.js] Invalid number']), 'b.js': built(['x']) }))).findings).toEqual([]);
  });

  it('does not look at the server output: a key name there is fine', async () => {
    expect((await on(build({ 'a.js': built(['x']) }, { '.next/server/chunks/s.js': 'process.env.HELIUS_API_KEY' }))).findings).toEqual([]);
  });

  it('fails a page whose first-load JavaScript is over the budget, and says there is no build when there is none', async () => {
    const noise = Array.from({ length: 3000 }, (_, i) => `v${(i * 7919) % 10007}x${i}`).join('');
    const budget = makeTree({ 'b.json': JSON.stringify({ gzipBytesPerPage: 1000 }) });
    const over = await on(build({ 'a.js': built([noise]) }), { budgetFile: join(budget, 'b.json') });
    expect(ruleSet(over.findings)).toEqual(['budget']);
    expect((await on({ 'x.txt': '' })).findings.map((f) => f.rule)).toEqual(['no-build']);
  });

  it('finds the chunks of a page from the build manifests', () => {
    const root = makeTree({
      ...page('page', ['static/chunks/root.js']),
      ...page('_not-found/page', ['static/chunks/root.js'], ['static/chunks/extra.js']),
    });
    const next = join(root, '.next');
    expect(bundle.pageChunks(next, '/page')).toEqual(['static/chunks/root.js']);
    expect(bundle.pageChunks(next, '/_not-found/page')).toEqual(['static/chunks/extra.js', 'static/chunks/root.js']);
  });
});

describe('check:harness', () => {
  const on = async (files: Record<string, string>) => await harness.check(makeTree(files));
  it('passes a tree without a harness and says what it will check once there is one', async () => {
    const { findings, notes } = await on({ 'src/app/page.tsx': 'export default null;\n' });
    expect(findings).toEqual([]);
    expect(notes?.join(' ')).toContain('does not exist yet');
  });

  it('flags a harness route, file, flag or script before R1.10 builds it', async () => {
    expect(ruleSet((await on({ 'src/app/dev-harness/page.tsx': '' })).findings)).toEqual(['exists']);
    expect(ruleSet((await on({ 'src/server/harness-guard.ts': '' })).findings)).toEqual(['exists']);
    expect(ruleSet((await on({ '.env.example': 'HARNESS_ENABLED=true\n' })).findings)).toEqual(['exists']);
    expect(ruleSet((await on({ 'package.json': '{"scripts":{"harness":"next dev"}}' })).findings)).toEqual(['exists']);
    expect(ruleSet((await on({ 'src/server/env.ts': 'const HARNESS = z.string();' })).findings)).toEqual(['exists']);
  });

  it('flags a harness in the production build', async () => {
    expect(ruleSet((await on({ '.next/BUILD_ID': 'x', '.next/app-path-routes-manifest.json': '{"/dev-harness/page":"/dev-harness"}' })).findings)).toEqual(['in-build']);
    expect(ruleSet((await on({ '.next/BUILD_ID': 'x', '.next/server/app/dev-harness/page.js': '' })).findings)).toEqual(['in-build']);
    expect((await on({ '.next/BUILD_ID': 'x', '.next/app-path-routes-manifest.json': '{"/page":"/"}' })).findings).toEqual([]);
  });
});
