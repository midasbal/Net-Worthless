// The docs' words around the pages, the pages in their order, and the same pages as Markdown.
import { CHECK_TEXT } from '../check';
import { developerPages, type BuildCounts } from './developers';
import { DOC_SLUGS, type Block, type DocPage, type DocSlug } from './types';
import { usingPages, type Recorded } from './using';

export const DOCS_TEXT = {
  name: 'Docs',
  groups: { use: 'Using Net Worthless', dev: 'For developers' },
  app: 'Open the app',
  home: 'Front page',
  skip: 'Skip to the page',
  nav: 'Docs pages',
  menu: 'Menu',
  closeMenu: 'Close the menu',
  search: 'Search the docs',
  searchShort: 'Search',
  searchKey: 'Ctrl K',
  searchLabel: 'Search page titles and headings',
  searchNote: 'Searched in your browser. Nothing is sent anywhere.',
  noResults: 'Nothing in the titles or headings matches that.',
  closeSearch: 'Close search',
  onThisPage: 'On this page',
  related: 'Related',
  previous: 'Previous',
  next: 'Next',
  copy: 'Copy as Markdown',
  copyShort: 'Copy',
  lastTrade: 'Today',
  current: 'A price whose pool just traded is current',
  ourServer: 'Our server',
  copied: 'Copied',
  copyFailed: 'Could not copy',
  pass: 'Passes every one',
} as const;

export const pageTitle = (title: string) => `${title} | ${DOCS_TEXT.name} | Net Worthless`;

export function docPages(recorded: Recorded, counts: BuildCounts): readonly DocPage[] {
  const all = [...usingPages(recorded), ...developerPages(counts)];
  return DOC_SLUGS.map((slug) => all.find((page) => page.slug === slug)!);
}

export const isDocSlug = (text: string): text is DocSlug => (DOC_SLUGS as readonly string[]).includes(text);

/** Where a page lives. */
export const docPath = (slug: DocSlug) => `/docs/${slug}`;

export interface IndexEntry {
  readonly slug: DocSlug;
  readonly group: DocPage['group'];
  readonly title: string;
  readonly summary: string;
  readonly headings: readonly { readonly id: string; readonly text: string }[];
}

export const headingsOf = (page: DocPage) => page.blocks.flatMap((block) => (block.kind === 'h' ? [{ id: block.id, text: block.text }] : []));

export const searchIndex = (pages: readonly DocPage[]): readonly IndexEntry[] =>
  pages.map((page) => ({ slug: page.slug, group: page.group, title: page.title, summary: page.summary, headings: headingsOf(page) }));

const bullets = (lines: readonly string[]) => lines.map((line) => `- ${line}`).join('\n');
const cell = (text: string) => text.replaceAll('|', '\\|');
const table = (head: readonly string[], rows: readonly (readonly string[])[]) =>
  [head, head.map(() => '---'), ...rows].map((row) => `| ${row.map(cell).join(' | ')} |`).join('\n');
const named = (title: string, text: string | undefined) => (text === undefined ? title : `**${title}.** ${text}`);

function markdownOf(block: Block, repository: string): string {
  const links = (text: string) => text.replace(/\]\(repo\)/g, `](${repository})`).replace(/\]\(([a-z-]+)\)/g, '](/docs/$1)');
  switch (block.kind) {
    case 'h':
      return `## ${block.text}`;
    case 'p':
      return links(block.text);
    case 'list':
      return bullets(block.items);
    case 'steps':
      return block.items.map((item, i) => `${i + 1}. ${named(item.title, item.text)}`).join('\n');
    case 'note':
      return `> **${block.title}.** ${block.text}`;
    case 'table':
      return table(block.head, block.rows);
    case 'code':
      return `${block.label}:\n\n\`\`\`sh\n${block.lines.join('\n')}\n\`\`\``;
    case 'stats':
      return bullets(block.items.map((item) => `**${item.value}** ${item.label}`));
    case 'tiles':
      return bullets(block.items.map((item) => named(item.tag === undefined ? item.title : `${item.title} (${item.tag})`, item.text)));
    case 'flow':
      return `${block.caption}\n\n${block.nodes.map((node, i) => `${i + 1}. ${named(node.title, node.text)}`).join('\n')}`;
    case 'gate':
      return `${block.caption}\n\n${block.steps.map((step, i) => `${i + 1}. ${step.ask} (${step.by}) ${block.stops}: ${step.stop}`).join('\n')}\n\n${named(block.end.title, block.end.text)}`;
    case 'pipeline':
      return `${block.caption}\n\n${block.stages.map((stage, i) => `${i + 1}. **${stage.title}** (${stage.where}). ${stage.text}`).join('\n')}`;
    case 'lineage':
      return bullets(block.items.map((item) => `**${item.figure}.** From: ${item.from.join('; ')}. ${item.how}`));
    case 'scale':
      return `${block.caption}\n\n${bullets(block.marks.map((mark) => `${mark.at}: ${mark.label}`))}`;
    case 'wires':
      return `${block.caption}\n\n${bullets(block.lanes.map((lane) => `${lane.path.join(' > ')}: ${lane.what}`))}`;
    case 'layers':
      return `${block.caption}\n\n${table(['Layer', 'Path', 'What it holds', 'Rule'], block.items.map((l) => [l.name, l.path, l.text, l.rule]))}`;
    case 'story':
      return `${block.name}: ${block.listedLabel} ${block.listed}; ${block.realLabel} ${block.real}. ${block.caption}`;
    case 'address':
      return `${block.label}: ${block.address}\n\n${block.text}`;
    case 'who':
      return bullets(CHECK_TEXT.who.parties.map((party) => `**${party.name}** (${party.direct ? CHECK_TEXT.who.direct : CHECK_TEXT.who.relayed}). ${CHECK_TEXT.who.sees}: ${party.sees}. ${CHECK_TEXT.who.never}: ${party.never}.`));
  }
}

export const toMarkdown = (page: DocPage, repository: string): string =>
  `# ${page.title}\n\n${page.summary}\n\n${page.blocks.map((block) => markdownOf(block, repository)).filter((text) => text !== '').join('\n\n')}\n`;

export type { BuildCounts, Recorded };
