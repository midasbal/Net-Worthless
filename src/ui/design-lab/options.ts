// The options of the design preview: hero concepts, palettes, font pairings, wordmarks and motion, how a selection is written in the
// URL, and the contrast of each palette's text on its background. Nothing about a wallet is ever in the URL: h, p, f, w and m only.

/** Every colour of a palette, flat. The CSS (design-lab.css) holds the same values; a test keeps them equal. */
export interface Palette {
  readonly id: 'ink' | 'gecko' | 'paper' | 'carbon' | 'oxblood' | 'ink-gecko' | 'ink-jade';
  readonly bg: string;
  readonly surface: string;
  readonly raised: string;
  readonly line: string;
  readonly text: string;
  readonly text2: string;
  readonly text3: string;
  readonly accent: string;
  /** Text on the accent (the primary button). */
  readonly onAccent: string;
  readonly verified: string;
  readonly refused: string;
  readonly warning: string;
  /** A third text level as first proposed, where it failed AA and was lifted. */
  readonly proposedText3?: string;
}

export const PALETTES: readonly Palette[] = [
  { id: 'ink', bg: '#0b0b0a', surface: '#141412', raised: '#1b1a17', line: '#2a2824', text: '#ede9e1', text2: '#a39e94', text3: '#878279', accent: '#f2b53a', onAccent: '#17130a', verified: '#5ccb8a', refused: '#e4573d', warning: '#e08a3c', proposedText3: '#6b675f' },
  { id: 'gecko', bg: '#0d1217', surface: '#131a21', raised: '#19222b', line: '#26313b', text: '#ffffff', text2: '#b2bcc5', text3: '#86929d', accent: '#4bcc00', onAccent: '#071005', verified: '#a6ef5f', refused: '#ff7059', warning: '#f5b942' },
  { id: 'paper', bg: '#f3efe6', surface: '#fbf9f4', raised: '#ebe5d8', line: '#d8d0bf', text: '#17150f', text2: '#47423a', text3: '#666054', accent: '#1f3d99', onAccent: '#f8f6ef', verified: '#1c6641', refused: '#a4301d', warning: '#855500' },
  { id: 'carbon', bg: '#0e0f11', surface: '#16181b', raised: '#1d2024', line: '#2b2f35', text: '#ecedef', text2: '#a9adb5', text3: '#838892', accent: '#9ab9ea', onAccent: '#0c1320', verified: '#66c890', refused: '#ec6a54', warning: '#e3a94d' },
  { id: 'oxblood', bg: '#140d0e', surface: '#1d1416', raised: '#261a1d', line: '#3a2a2d', text: '#f3ebe4', text2: '#b9a8a1', text3: '#93827c', accent: '#e8d3ad', onAccent: '#1d120e', verified: '#7fc99c', refused: '#f36c53', warning: '#e6a64c' },
  // The ink ground of p=1 with a green: the accent is also "real value" and "verified" (one positive colour), red is refused, amber care.
  { id: 'ink-gecko', bg: '#0b0b0a', surface: '#141412', raised: '#1b1a17', line: '#2a2824', text: '#ede9e1', text2: '#a39e94', text3: '#878279', accent: '#4bcc00', onAccent: '#0a1403', verified: '#4bcc00', refused: '#e4573d', warning: '#eda63a' },
  { id: 'ink-jade', bg: '#0b0b0a', surface: '#141412', raised: '#1b1a17', line: '#2a2824', text: '#ede9e1', text2: '#a39e94', text3: '#878279', accent: '#43c6a0', onAccent: '#04150f', verified: '#43c6a0', refused: '#e4573d', warning: '#eda63a' },
];

export const HEROES = ['statement', 'strike', 'xray', 'evidence'] as const;
export type HeroId = (typeof HEROES)[number];
export const FONTS = ['schibsted', 'statement', 'wide', 'gloock', 'familjen'] as const;
export const WORDMARKS = ['less', 'struck', 'total', 'letter', 'minus', 'drop'] as const;
export type FontId = (typeof FONTS)[number];
export type WordmarkId = (typeof WORDMARKS)[number];

/** What the builder fixed after round 1, and what is recommended for the rest (planning/DESIGN_OPTIONS.md), marked on the page. */
export const CHOSEN = { font: 'familjen', wordmark: 'drop' } as const;
export const RECOMMENDED = { hero: 'evidence', palette: 'ink-jade' } as const;

export interface Selection {
  readonly hero: HeroId;
  readonly palette: Palette['id'];
  readonly font: FontId;
  readonly wordmark: WordmarkId;
  readonly motion: boolean;
}

const LETTERS = 'abcde';

export const DEFAULT_SELECTION: Selection = { hero: RECOMMENDED.hero, palette: RECOMMENDED.palette, font: CHOSEN.font, wordmark: CHOSEN.wordmark, motion: true };

/** `?h=4&p=7&f=e&w=6&m=on`: hero and palette by number, font by letter, wordmark by number, motion on or off. Anything else is the default. */
export function selectionFrom(query: { readonly [key: string]: string | readonly string[] | undefined }): Selection {
  const one = (key: string) => (typeof query[key] === 'string' ? (query[key] as string) : '');
  const at = <T>(list: readonly T[], key: string): T | undefined => (/^[1-9]$/.test(one(key)) ? list[parseInt(one(key), 10) - 1] : undefined);
  const letter = one('f');
  return {
    hero: at(HEROES, 'h') ?? DEFAULT_SELECTION.hero,
    palette: at(PALETTES, 'p')?.id ?? DEFAULT_SELECTION.palette,
    font: (letter.length === 1 && LETTERS.includes(letter) ? FONTS[LETTERS.indexOf(letter)] : undefined) ?? DEFAULT_SELECTION.font,
    wordmark: at(WORDMARKS, 'w') ?? DEFAULT_SELECTION.wordmark,
    motion: one('m') === 'off' ? false : one('m') === 'on' ? true : DEFAULT_SELECTION.motion,
  };
}

export const codeOf = (s: Selection) => ({
  h: HEROES.indexOf(s.hero) + 1,
  p: PALETTES.findIndex((p) => p.id === s.palette) + 1,
  f: LETTERS[FONTS.indexOf(s.font)] as string,
  w: WORDMARKS.indexOf(s.wordmark) + 1,
  m: s.motion ? 'on' : 'off',
});

export const queryOf = (s: Selection): string => {
  const c = codeOf(s);
  return `?h=${c.h}&p=${c.p}&f=${c.f}&w=${c.w}&m=${c.m}`;
};

// ---- contrast (WCAG 2) -------------------------------------------------------------------------------------------------

function luminance(hex: string): number {
  const channel = (at: number) => {
    const c = parseInt(hex.slice(at, at + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

export function contrast(a: string, b: string): number {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y) as [number, number];
  return (high + 0.05) / (low + 0.05);
}

/** Cut, never rounded up, so that a figure shown as 4.5 is at least 4.5. */
export const ratio = (a: string, b: string): string => (Math.floor(contrast(a, b) * 10) / 10).toFixed(1);
