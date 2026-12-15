// One docs page: its title with the highlight on the last word, the summary, the blocks, the related pages, and the pages
// before and after it.
import { REPOSITORY_URL } from '@core/constants';
import { DOCS_TEXT, headingsOf, toMarkdown } from '@core/copy/docs';
import type { DocPage as Page } from '@core/copy/docs/types';

import { Icon } from '../landing/Icon';
import { Mark } from '../landing/Mark';

import { Blocks } from './Blocks';
import { Copy } from './Copy';
import { DocLink } from './DocLink';
import { Rail } from './Rail';

/** The highlight's block is fitted to the word: taller for one that hangs below the line, shorter for one with no tall letter. */
const shape = (word: string) => ({ 'data-down': /[gjpqy]/.test(word) ? '' : undefined, 'data-low': /[A-Zbdfhijklt]/.test(word) ? undefined : '' });

export function DocPage({ page, pages }: { readonly page: Page; readonly pages: readonly Page[] }) {
  const at = pages.findIndex((p) => p.slug === page.slug);
  const [previous, next] = [pages[at - 1], pages[at + 1]];
  const cut = page.title.lastIndexOf(' ') + 1;
  const [lead, word] = [page.title.slice(0, cut), page.title.slice(cut)];
  const headings = headingsOf(page);
  return (
    <div className="dc-page">
      <main id="main" tabIndex={-1}>
        <article>
          <header className="dc-head">
            <p className="dc-crumb">
              <Icon name={page.icon} />
              {DOCS_TEXT.groups[page.group]}
            </p>
            <h1 className="dc-title" {...shape(word)}>
              <Mark heading={[lead, word, '']} />
            </h1>
            <p className="dc-summary">{page.summary}</p>
            {page.group === 'dev' && <Copy text={toMarkdown(page, REPOSITORY_URL)} />}
          </header>
          <Blocks blocks={page.blocks} />
        </article>
        <section className="dc-related" aria-labelledby="dc-related-h">
          <h2 id="dc-related-h">{DOCS_TEXT.related}</h2>
          <ul>
            {page.related.map((slug) => {
              const other = pages.find((p) => p.slug === slug)!;
              return (
                <li key={slug}>
                  <DocLink to={slug}>
                    <Icon name={other.icon} />
                    <b>{other.title}</b>
                    <span>{other.summary}</span>
                  </DocLink>
                </li>
              );
            })}
          </ul>
        </section>
        <nav className="dc-turn" aria-label={`${DOCS_TEXT.previous}, ${DOCS_TEXT.next}`}>
          {previous && (
            <DocLink to={previous.slug} rel="prev">
              <span>{DOCS_TEXT.previous}</span>
              <b>{previous.title}</b>
            </DocLink>
          )}
          {next && (
            <DocLink to={next.slug} rel="next">
              <span>{DOCS_TEXT.next}</span>
              <b>{next.title}</b>
            </DocLink>
          )}
        </nav>
      </main>
      {headings.length > 1 && <Rail key={page.slug} headings={headings} />}
    </div>
  );
}
