// check:render (roadmap R0.9, THREAT_MODEL GAP-3, rule X4, SPEC v1.4.5): untrusted text reaches the page only as a text child.
// Banned in src/, with an empty allowlist: raw HTML sinks, inline style attributes (the CSP has no allowance for them, and nonces
// do not cover attributes), an href that is not a literal or a named constant (so no link is built from a token field), and
// autolinking libraries. The share card draws text through the canvas text API, which none of this touches.
import { finding, runCli, sorted } from './lib/report.mjs';
import { extensionOf, lineOf, readText, walk } from './lib/tree.mjs';
import { codeOnly } from './lib/source.mjs';

const GUARD = 'check:render';

const SINKS = [
  { rule: 'html-sink', re: /dangerouslySetInnerHTML/g, message: 'raw HTML is never rendered: use a text child' },
  { rule: 'html-sink', re: /\.(?:innerHTML|outerHTML)\b|\binsertAdjacentHTML\b|\bdocument\.write(?:ln)?\b|\bsrcdoc\b/g, message: 'a DOM sink that parses HTML' },
  { rule: 'inline-style', re: /\bsetAttribute\(\s*['"`]style['"`]/g, message: 'a style attribute set from script: the CSP blocks it' },
  { rule: 'autolink', re: /from\s+['"](?:react-linkify|linkify[\w-]*|autolinker|linkifyjs)['"]/g, message: 'autolinking turns token text into links (X4)' },
];
// Only in files that can hold JSX: `style=` as a JSX attribute, or a `style:` prop object.
const JSX_STYLE = [/\sstyle\s*=\s*[{"'`]/g, /[{,]\s*style\s*:\s*[{(]/g];
const HREF = /\bhref\s*=\s*(\{[^}]*\}|"[^"]*"|'[^']*')/g;
// A literal, a template with no expression, or one constant (UPPER_SNAKE or a property chain of them) is not user data.
const SAFE_HREF = /^\{\s*(?:['"`][^'"`$]*['"`]|[A-Z][A-Z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)*)\s*\}$/;

export async function check(root) {
  const findings = [];
  for (const file of walk(root)) {
    if (!file.rel.startsWith('src/') || !['ts', 'tsx', 'js', 'jsx', 'mjs'].includes(extensionOf(file.rel))) continue;
    const text = readText(file);
    if (text === null) continue;
    const code = codeOnly(text);
    for (const { rule, re, message } of SINKS) {
      for (const match of code.matchAll(re)) findings.push(finding(GUARD, rule, file.rel, message, lineOf(code, match.index ?? 0)));
    }
    if (['tsx', 'jsx'].includes(extensionOf(file.rel))) {
      for (const re of JSX_STYLE) for (const match of code.matchAll(re)) findings.push(finding(GUARD, 'inline-style', file.rel, 'an inline style attribute: the CSP blocks it (SPEC 10); use a class', lineOf(code, match.index ?? 0)));
    }
    for (const match of code.matchAll(HREF)) {
      const value = match[1] ?? '';
      if (value.startsWith('{') ? !SAFE_HREF.test(value) : false) findings.push(finding(GUARD, 'dynamic-href', file.rel, 'an href built from an expression: only literals and named constants (X4: never from a token field)', lineOf(code, match.index ?? 0)));
    }
  }
  return { findings: sorted(findings) };
}

await runCli(import.meta.url, GUARD, check);
