import { describe, expect, it } from 'vitest';

import { REPOSITORY_URL } from '@core/constants';
import { docPages, headingsOf, isDocSlug, searchIndex, toMarkdown } from '@core/copy/docs';
import { DOC_SLUGS } from '@core/copy/docs/types';

const pages = docPages(
  { held: 3, orcaListed: '$2', orcaPool: '$1', closeAccounts: 4, closeSol: '0.004' },
  { testFiles: 1, liveFiles: 2, recordings: 3, guards: 7, budgetKb: 186 },
);

describe('the docs pages', () => {
  it('has a page for every address, in the order of the sidebar', () => {
    expect(pages.map((page) => page.slug)).toEqual([...DOC_SLUGS]);
    expect(searchIndex(pages)).toHaveLength(DOC_SLUGS.length);
  });

  it('links only to pages that exist', () => {
    for (const page of pages) {
      expect(page.related.every((slug) => isDocSlug(slug) && slug !== page.slug), page.slug).toBe(true);
      const targets = [...JSON.stringify(page.blocks).matchAll(/\]\(([a-z-]+)\)/g)].map((m) => m[1]!);
      for (const target of targets) expect(target === 'repo' || isDocSlug(target), `${page.slug}: ${target}`).toBe(true);
    }
  });

  it('gives every heading of a page its own anchor', () => {
    for (const page of pages) {
      const ids = headingsOf(page).map((heading) => heading.id);
      expect(new Set(ids).size, page.slug).toBe(ids.length);
    }
  });

  it('writes each page as Markdown, with its links and without the mark-up of the site', () => {
    for (const page of pages) {
      const text = toMarkdown(page, REPOSITORY_URL);
      expect(text.startsWith(`# ${page.title}\n`), page.slug).toBe(true);
      expect(text, page.slug).not.toMatch(/\]\(repo\)|undefined|\[object/);
    }
  });
});
