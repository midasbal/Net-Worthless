// check:copy (roadmap R0.9, SPEC 5 attribution, 8.1 honesty rules, 15 items 7 to 9).
//  1. No em dash (U+2014) in any text file of the repository; an en dash (U+2013) only between digits (a number range).
//  2. The CoinGecko attribution is exactly SPEC's: "Powered by Coingecko API" linked to SPEC's UTM URL. Any other spelling of that
//     line, or another URL for it, in the product copy is a finding. The text itself is `ATTRIBUTION` in src/core/constants.ts (R0.3).
//  3. Product copy never implies partnership or endorsement and never uses the words SPEC 8.1 forbids (word-boundary matches).
//  4. Jupiter's "Powered by Jupiter" and "Metis" are required where SPEC 4.6 and 10 place them (the sell flow and the footer):
//     reported as pending until the UI exists.
// Product copy = string literals and JSX text of src/ui, src/app, the copy folders of src/core and the API answers of
// src/server/api (their fixed messages reach the user), plus README.md and FEEDBACK.md. Token names and symbols are user data and are never scanned (they live in fixtures and tests, which are not copy).
import { finding, runCli, sorted } from './lib/report.mjs';
import { extensionOf, lineOf, readText, walk } from './lib/tree.mjs';
import { copyStrings } from './lib/source.mjs';

const GUARD = 'check:copy';
const EM_DASH = '\u2014';
const EN_DASH = '\u2013';

// SPEC 5, "Attribution rules": the text and the link, verbatim.
export const ATTRIBUTION = { text: 'Powered by Coingecko API', url: 'https://www.coingecko.com/en/api/?utm_source=networthless&utm_medium=referral' };
// SPEC 8.1, "Never imply partnership or endorsement" (the same applies to Jupiter and Helius).
const ENDORSEMENT = ['official data partner', 'in collaboration with', 'endorsed by', 'recommended by', 'partner', 'partners', 'partnership', 'partnerships', 'official', 'officially'];
// SPEC 8.1, the first bullet: words that do not appear in product copy.
const FORBIDDEN = ['tax', 'taxes', 'taxable', 'gain', 'gains', 'loss', 'losses', 'deduction', 'deductions', 'profit', 'profits', 'return on investment', 'rug', 'rugged', 'scam', 'scams', 'spam', 'died', 'worthless-because'];
// Named exceptions to the list above, each from SPEC itself.
const PHRASE_ALLOWED = [
  { phrase: /\bspam-heavy\b/gi, reason: 'SPEC 4.1: the example chip "Example: spam-heavy wallet"' },
  { phrase: /\bnot tax, legal or investment advice\b/gi, reason: 'SPEC 8.1: the README disclaimer' },
];

// The share card (R5.2, the builder's decision F): words that judge a token never appear in its wording. "worthless" is allowed
// only in the tagline, which is about the idea. The runtime list for symbols is CARD_BANNED_WORDS in src/core/constants.ts.
export const CARD_WORDS = ['dead', 'fake', 'junk', 'scam', 'rug', 'worthless'];
const CARD_FILE = 'src/core/copy/share-card.ts';
const TAGLINE_RE = /net worth, less the worthless\./gi;

const wordRe = (words) => new RegExp(`(?<![\\w-])(?:${words.map((w) => w.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&')).join('|')})(?![\\w-])`, 'gi');
const ENDORSEMENT_RE = wordRe(ENDORSEMENT);
const FORBIDDEN_RE = wordRe(FORBIDDEN);
const CARD_RE = wordRe(CARD_WORDS);

// All product copy lives in src/core/copy (or the UI), where the words above are checked. A sentence anywhere else in the logic
// would escape them. A sentence: three words or more, starting with a capital or a placeholder and ending like one. Developer
// errors in this repository start in lower case, so they are not caught.
const isLogicFile = (rel) => /^src\/(?:core|client|server)\//.test(rel) && !rel.startsWith('src/core/copy/') && ['ts', 'tsx'].includes(extensionOf(rel));
const isSentence = (text) => /^(?:\$\{|["']?[A-Z])/.test(text) && /[.!?]["']?$/.test(text) && text.split(/\s+/).filter((w) => /[A-Za-z]/.test(w)).length >= 3;

const isCopyFile = (rel) =>
  (/^src\/(?:ui|app)\//.test(rel) || /^src\/core\/(?:copy|templates)\//.test(rel) || /^src\/server\/api\//.test(rel)) && ['ts', 'tsx', 'js', 'jsx'].includes(extensionOf(rel));

function scrub(text) {
  let out = text;
  for (const { phrase } of PHRASE_ALLOWED) out = out.replace(phrase, (m) => ' '.repeat(m.length));
  return out;
}

export async function check(root) {
  const findings = [];
  const notes = [];
  let uiFiles = 0;
  let jupiterWording = false;
  for (const file of walk(root)) {
    const text = readText(file);
    if (text === null) continue;
    // 1. dashes, in every text file
    let offset = 0;
    for (const line of text.split('\n')) {
      if (line.includes(EM_DASH)) findings.push(finding(GUARD, 'em-dash', file.rel, 'an em dash (U+2014): use a comma, a colon or two sentences', lineOf(text, offset)));
      if (line.includes(EN_DASH) && /(?<!\d)\u2013|\u2013(?!\$?\d)/.test(line)) findings.push(finding(GUARD, 'en-dash', file.rel, 'an en dash (U+2013) that is not inside a number range', lineOf(text, offset)));
      offset += line.length + 1;
    }
    // 2. no product sentence outside the copy folder
    if (isLogicFile(file.rel)) {
      for (const piece of copyStrings(text)) if (isSentence(piece.text)) findings.push(finding(GUARD, 'sentence-outside-copy', file.rel, 'a sentence a user could read belongs in src/core/copy', piece.line));
    }
    // 3 to 5. copy surfaces
    const isDoc = file.rel === 'README.md' || file.rel === 'FEEDBACK.md';
    if (!isCopyFile(file.rel) && !isDoc) continue;
    if (/^src\/ui\//.test(file.rel) && file.rel !== 'src/ui/index.ts') {
      uiFiles += 1;
      if (text.includes('ATTRIBUTION.jupiter')) jupiterWording = true;
    }
    const pieces = isDoc ? text.split('\n').map((t, i) => ({ text: t, line: i + 1 })) : copyStrings(text);
    for (const piece of pieces) {
      const clean = scrub(piece.text);
      if (file.rel === CARD_FILE) {
        for (const m of piece.text.replace(TAGLINE_RE, ' ').matchAll(CARD_RE)) findings.push(finding(GUARD, 'card-word', file.rel, `"${m[0].toLowerCase()}" is a word a share card never carries`, piece.line));
      }
      for (const m of clean.matchAll(ENDORSEMENT_RE)) findings.push(finding(GUARD, 'endorsement', file.rel, `"${m[0].toLowerCase()}" can imply partnership or endorsement (SPEC 8.1)`, piece.line));
      // A percentage is written without a space: 96.7%.
      if (/[0-9}]\s+%/.test(piece.text)) findings.push(finding(GUARD, 'percent-space', file.rel, 'a percentage is written without a space (96.7%)', piece.line));
      for (const m of clean.matchAll(FORBIDDEN_RE)) findings.push(finding(GUARD, 'forbidden-word', file.rel, `"${m[0].toLowerCase()}" is a word product copy never uses (SPEC 8.1)`, piece.line));
      if (/coingecko\s+api/i.test(piece.text) && /powered\s+by/i.test(piece.text) && !piece.text.includes(ATTRIBUTION.text)) findings.push(finding(GUARD, 'attribution', file.rel, `the attribution line must read exactly "${ATTRIBUTION.text}"`, piece.line));
      for (const m of piece.text.matchAll(/https?:\/\/(?:www\.)?coingecko\.com\/en\/api[^\s"'`)<>]*/gi)) {
        if (m[0] !== ATTRIBUTION.url) findings.push(finding(GUARD, 'attribution', file.rel, "the CoinGecko link must be SPEC's UTM URL exactly", piece.line));
      }
      if (/powered by jupiter/i.test(piece.text) || /\bmetis\b/i.test(piece.text)) jupiterWording = true;
    }
  }
  // The constants are the one source of the attribution text: they must be SPEC's, verbatim.
  const constants = walk(root).find((f) => f.rel === 'src/core/constants.ts');
  const constantsText = constants ? readText(constants) ?? '' : '';
  if (!constantsText.includes(`'${ATTRIBUTION.text}'`) || !constantsText.includes(`'${ATTRIBUTION.url}'`)) findings.push(finding(GUARD, 'attribution', 'src/core/constants.ts', 'ATTRIBUTION.coingecko must hold the SPEC text and UTM URL verbatim'));
  if (!/powered by jupiter/i.test(constantsText) || !/\bmetis\b/i.test(constantsText)) findings.push(finding(GUARD, 'attribution', 'src/core/constants.ts', 'ATTRIBUTION.jupiter must hold "Powered by Jupiter" and "Metis" (SPEC 10)'));
  if (uiFiles === 0) notes.push('pending until the UI exists (src/ui has no component yet): the CoinGecko line once per data section and in the footer and share card (SPEC 5), and "Powered by Jupiter" with "Metis" near the sell flow and in the footer (SPEC 4.6, 10) will be required where they are placed');
  else if (!jupiterWording) findings.push(finding(GUARD, 'attribution', 'src/ui', 'the UI exists but "Powered by Jupiter" and "Metis" appear in none of its copy (SPEC 4.6, 10)'));
  return { findings: sorted(findings), notes };
}

await runCli(import.meta.url, GUARD, check);
