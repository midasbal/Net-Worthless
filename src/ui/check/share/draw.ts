// The share card, drawn on a canvas with the site's own fonts and colours. It draws what `shareCard` decided and nothing else:
// the sentence, the figures, the date and times, the two attribution lines, the canonical address and, only if chosen, the
// wallet's. Flat colour, hairlines and the dot grid; no image is loaded.
import { SHARE_TEXT } from '@core/copy/share-sheet';

import type { CardState } from '@client/card';

export const CARD_WIDTH = 1200;
export const CARD_HEIGHT = 675;
const MARGIN = 64;
const INNER = CARD_WIDTH - MARGIN * 2;

export interface Palette {
  readonly bg: string;
  readonly surface: string;
  readonly line: string;
  readonly text: string;
  readonly text2: string;
  readonly text3: string;
  readonly accent: string;
}

export interface Fonts {
  /** The families as CSS names them. */
  readonly sans: string;
  readonly mono: string;
}

/** The part of a 2D context the card uses, so that a test can record what is drawn. */
export type Surface = Pick<CanvasRenderingContext2D, 'fillText' | 'measureText' | 'fillRect' | 'beginPath' | 'arc' | 'fill' | 'font' | 'fillStyle' | 'textBaseline' | 'textAlign'>;

/** A figure's words and its amount, apart: the amount is set large. The two joined by a space are the figure. */
export function splitFigure(figure: string): readonly [string, string] {
  const at = figure.search(/\$[\d,]|\d[\d,.]* SOL$/);
  return at <= 0 ? ['', figure] : [figure.slice(0, at).trim(), figure.slice(at)];
}

function wrap(ctx: Surface, text: string, width: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    const next = line === '' ? word : `${line} ${word}`;
    if (line !== '' && ctx.measureText(next).width > width) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  return line === '' ? lines : [...lines, line];
}

const timeOfDay = (ms: number): string => new Date(ms).toISOString().slice(11, 19);

export function drawCard(ctx: Surface, state: Extract<CardState, { kind: 'card' }>, colour: Palette, font: Fonts): void {
  const { card, gapIsReal, times } = state;
  const sans = (size: number, weight = 400) => `${weight} ${size}px ${font.sans}`;
  const mono = (size: number, weight = 400) => `${weight} ${size}px ${font.mono}`;
  const write = (text: string, x: number, y: number, style: string, fill: string, align: CanvasTextAlign = 'left') => {
    ctx.font = style;
    ctx.fillStyle = fill;
    ctx.textAlign = align;
    ctx.fillText(text, x, y);
  };
  const rule = (x: number, y: number, width: number, height: number, fill: string) => {
    ctx.fillStyle = fill;
    ctx.fillRect(x, y, width, height);
  };
  ctx.textBaseline = 'alphabetic';

  rule(0, 0, CARD_WIDTH, CARD_HEIGHT, colour.bg);
  ctx.fillStyle = colour.line;
  for (let x = 24; x < CARD_WIDTH; x += 24) {
    for (let y = 24; y < CARD_HEIGHT; y += 24) {
      ctx.beginPath();
      ctx.arc(x, y, 1, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // The wordmark, "less" dropped a step.
  const [worth, less] = SHARE_TEXT.wordmark;
  write(worth, MARGIN, 88, sans(34, 700), colour.text);
  const worthWidth = ctx.measureText(worth).width;
  write(less, MARGIN + worthWidth, 94, sans(34, 700), colour.accent);
  write(card.date, CARD_WIDTH - MARGIN, 88, mono(20), colour.text3, 'right');

  // The sentence, as large as the room between the wordmark and the figures lets it be, and centred in it.
  const sentence = card.headline?.text ?? card.reclaimed?.text ?? '';
  const second = card.headline && card.reclaimed ? card.reclaimed.text : '';
  ctx.font = sans(22);
  const under = second === '' ? [] : wrap(ctx, second, INNER);
  const room = 238 - (under.length === 0 ? 0 : under.length * 30 + 16);
  let size = 60;
  let lines: string[] = [];
  for (; size > 28; size -= 2) {
    ctx.font = sans(size, 600);
    lines = wrap(ctx, sentence, INNER);
    if (lines.length * size * 1.2 <= room) break;
  }
  const leading = Math.round(size * 1.2);
  let y = 128 + Math.round((238 - lines.length * leading - (under.length === 0 ? 0 : under.length * 30 + 16)) / 2) + size;
  for (const line of lines) {
    write(line, MARGIN, y, sans(size, 600), colour.text);
    y += leading;
  }
  y += 16 - leading + 30;
  for (const line of under) {
    write(line, MARGIN, y, sans(22), colour.text2);
    y += 30;
  }

  // The figures, side by side.
  const figures = card.figures.map(splitFigure);
  const gap = 12;
  const width = (INNER - gap * (figures.length - 1)) / Math.max(figures.length, 1);
  // One size for every amount: the largest at which the longest fits its tile.
  let big = 46;
  for (; big > 22; big -= 2) {
    ctx.font = mono(big, 500);
    if (figures.every(([, amount]) => ctx.measureText(amount).width <= width - 40)) break;
  }
  figures.forEach(([label, amount], i) => {
    const x = MARGIN + i * (width + gap);
    rule(x, 388, width, 132, colour.surface);
    const could = card.figures[i]?.startsWith('Could sell') === true;
    write(label, x + 20, 424, sans(20, 600), colour.text2);
    const struck = gapIsReal && card.figures[i]?.startsWith('CoinGecko lists') === true;
    write(amount, x + 20, 488, mono(big, 500), could ? colour.accent : struck ? colour.text2 : colour.text);
    if (struck) rule(x + 16, 488 - Math.round(big * 0.33), ctx.measureText(amount).width + 8, 3, colour.text);
  });

  rule(MARGIN, 552, INNER, 1, colour.line);
  if (card.coingecko) write(card.coingecko.text, MARGIN, 588, sans(20, 600), colour.text);
  write(card.jupiter, MARGIN, 616, sans(18), colour.text2);
  const read = [
    times.prices === null ? null : SHARE_TEXT.times.prices(timeOfDay(times.prices)),
    times.quotes === null ? null : SHARE_TEXT.times.quotes(timeOfDay(times.quotes[0]), timeOfDay(times.quotes[1])),
  ].filter((part) => part !== null);
  if (read.length > 0) write(`${read.join(' · ')} · ${SHARE_TEXT.times.day(card.date)}`, MARGIN, 644, mono(15), colour.text3);
  write(card.canonicalAddress.replace('https://', ''), CARD_WIDTH - MARGIN, 588, mono(20, 500), colour.text, 'right');
  write(card.tagline, CARD_WIDTH - MARGIN, 616, sans(18), colour.text2, 'right');
  if (card.address !== null) write(card.address, CARD_WIDTH - MARGIN, 644, mono(15), colour.text2, 'right');
}
