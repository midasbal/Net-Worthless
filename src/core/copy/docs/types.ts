// The docs, as data: what a page says and what its figures show. Text is plain; `code` is between backticks and a link to
// another docs page is written [words](slug). check:copy reads this folder.

export const DOC_SLUGS = [
  'introduction',
  'check-a-wallet',
  'reading-the-numbers',
  'closing-empty-accounts',
  'burning-junk',
  'selling-one-token',
  'safety-and-privacy',
  'whats-next',
  'architecture',
  'data-sources',
  'transaction-safety',
  'security-model',
  'running-it',
  'testing',
] as const;
export type DocSlug = (typeof DOC_SLUGS)[number];

/** jade: what is good or goes ahead; amber: a warning or a stop to think; red: a refusal. */
export type Tone = 'plain' | 'good' | 'warning' | 'refused';

export type DocIcon = 'tag' | 'box' | 'clock' | 'key' | 'inbox' | 'pool' | 'bars' | 'coin' | 'eye' | 'check' | 'twice' | 'signals' | 'lock' | 'empty' | 'code' | 'flame' | 'swap' | 'picture' | 'server' | 'wallet' | 'alert' | 'share' | 'twins';

export interface Node {
  readonly title: string;
  readonly text?: string;
  readonly tone?: Tone;
  readonly icon?: DocIcon;
}

export type Block =
  | { readonly kind: 'h'; readonly id: string; readonly text: string }
  | { readonly kind: 'p'; readonly text: string }
  | { readonly kind: 'list'; readonly items: readonly string[] }
  | { readonly kind: 'steps'; readonly items: readonly Node[] }
  | { readonly kind: 'note'; readonly tone: Tone; readonly title: string; readonly text: string }
  | { readonly kind: 'table'; readonly caption: string; readonly head: readonly string[]; readonly rows: readonly (readonly string[])[] }
  | { readonly kind: 'code'; readonly label: string; readonly lines: readonly string[] }
  /** Large figures, each with what it is. */
  | { readonly kind: 'stats'; readonly items: readonly { readonly value: string; readonly label: string; readonly tone?: Tone }[] }
  | { readonly kind: 'tiles'; readonly items: readonly (Node & { readonly tag?: string })[] }
  /** Boxes joined by arrows: across on a wide screen, down on a phone. */
  | { readonly kind: 'flow'; readonly caption: string; readonly nodes: readonly Node[] }
  /** Questions in order; each has the answer that stops, and only the last box is reached by passing them all. */
  | { readonly kind: 'gate'; readonly caption: string; readonly pass: string; readonly stops: string; readonly steps: readonly { readonly ask: string; readonly by: string; readonly stop: string }[]; readonly end: Node }
  /** Numbered checks, in the order they run. */
  | { readonly kind: 'pipeline'; readonly caption: string; readonly stages: readonly { readonly title: string; readonly where: string; readonly text: string; readonly tone?: Tone }[] }
  /** Where a number on the screen comes from. */
  | { readonly kind: 'lineage'; readonly caption: string; readonly items: readonly { readonly figure: string; readonly tone?: Tone; readonly from: readonly string[]; readonly how: string }[] }
  /** A span of days with the points at which something changes. */
  | { readonly kind: 'scale'; readonly caption: string; readonly marks: readonly { readonly at: string; readonly label: string; readonly tone: Tone }[] }
  /** Requests: who asks, through what, of whom, for what. */
  | { readonly kind: 'wires'; readonly caption: string; readonly lanes: readonly { readonly path: readonly string[]; readonly what: string }[] }
  | { readonly kind: 'layers'; readonly caption: string; readonly items: readonly { readonly name: string; readonly path: string; readonly text: string; readonly rule: string }[] }
  /** One token's two figures: the listed one struck through, and what stands behind it. */
  | { readonly kind: 'story'; readonly caption: string; readonly name: string; readonly listedLabel: string; readonly listed: string; readonly realLabel: string; readonly real: string }
  /** The one address the app is served from, set large. */
  | { readonly kind: 'address'; readonly label: string; readonly address: string; readonly text: string }
  | { readonly kind: 'who' };

export interface DocPage {
  readonly slug: DocSlug;
  readonly group: 'use' | 'dev';
  readonly title: string;
  readonly summary: string;
  readonly icon: DocIcon;
  readonly related: readonly DocSlug[];
  readonly blocks: readonly Block[];
}
