// A small scanner for TypeScript and JSX source, enough for the guards: it removes comments (keeping line breaks, so line numbers
// stay true) and can list the string literals and JSX text, which is where product copy lives.

/** The source with comments blanked out; strings and templates are kept intact. */
export function codeOnly(text) {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    const next = text[i + 1];
    if (c === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i += 1;
    } else if (c === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end === -1 ? text.length : end + 2;
      out += text.slice(i, stop).replace(/[^\n]/g, ' ');
      i = stop;
    } else if (c === "'" || c === '"' || c === '`') {
      let j = i + 1;
      while (j < text.length && text[j] !== c) {
        if (text[j] === '\\') j += 1;
        else if (c !== '`' && text[j] === '\n') break;
        j += 1;
      }
      out += text.slice(i, j + 1);
      i = j + 1;
    } else {
      out += c;
      i += 1;
    }
  }
  return out;
}

/** String literal contents and JSX text nodes of a source file, with the line each starts on. */
export function copyStrings(text) {
  const code = codeOnly(text);
  const found = [];
  const lineAt = (offset) => code.slice(0, offset).split('\n').length;
  for (const match of code.matchAll(/(['"`])((?:\\.|(?!\1)[^\\\n])*)\1/g)) found.push({ text: match[2] ?? '', line: lineAt(match.index ?? 0) });
  // JSX text: what follows a tag on the same line, up to the next tag. Text that holds code punctuation is not text.
  for (const match of code.matchAll(/<\/?[A-Za-z][^<>\n]*>([^<>{}`\n]+)</g)) {
    const t = (match[1] ?? '').trim();
    if (t !== '' && !/[;=]/.test(t)) found.push({ text: t, line: lineAt((match.index ?? 0) + match[0].indexOf('>') + 1) });
  }
  return found;
}
