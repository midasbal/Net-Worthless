// The picture a shared link shows (Open Graph, and X's large card): the hero's story in one frame. Drawn once, when the site is
// built, from the site's own tokens, faces (src/app/_og, OFL) and figures. A .ts file with createElement and not JSX: the image
// renderer lays out with style objects, which never reach a browser (the output is a PNG), while check:render rightly refuses
// style attributes in the page's JSX.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { ImageResponse } from 'next/og';
import { createElement, type CSSProperties, type ReactNode } from 'react';

import { ATTRIBUTION } from '@core/constants';
import { PREVIEW_TEXT } from '@core/copy/site';
import { ORCA } from '@ui/landing/figures';

export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';
export const alt = PREVIEW_TEXT.alt(ORCA.value, ORCA.poolMoney);

// Each path is written out, so the build traces these four files and not the whole project.
const here = process.cwd();
const tokens = readFileSync(join(here, 'src/ui/theme/tokens.css'), 'utf8');
const token = (name: string): string => new RegExp(`--${name}: (#[0-9a-f]{6});`).exec(tokens)![1]!;

const box = (style: CSSProperties, ...children: readonly ReactNode[]) => createElement('div', { style: { display: 'flex', ...style } }, ...children);

export default function Image() {
  const [first, the, last] = PREVIEW_TEXT.headline;
  const [bg, line, text, text2, text3, accent] = ['bg', 'line', 'text', 'text2', 'text3', 'accent'].map(token) as [string, string, string, string, string, string];
  const picture = box(
    { width: '100%', height: '100%', flexDirection: 'column', justifyContent: 'space-between', padding: '52px 64px 44px', background: bg, color: text, fontFamily: 'Familjen', fontWeight: 700 },
    box({ alignItems: 'flex-start', fontSize: 42, letterSpacing: -1.6 }, box({}, 'Net Worth'), box({ marginTop: 8, color: accent }, 'less')),
    box(
      { justifyContent: 'space-between', alignItems: 'center' },
      box({ flexDirection: 'column', fontSize: 70, lineHeight: 1.04, letterSpacing: -2.8 }, box({}, first), box({}, box({ marginRight: 16 }, the.trim()), box({ color: accent }, last))),
      box(
        { flexDirection: 'column', alignItems: 'flex-end', fontFamily: 'Mono', fontWeight: 500 },
        box(
          { position: 'relative', fontSize: 76, letterSpacing: -4, color: text3 },
          box({}, ORCA.value),
          box({ position: 'absolute', left: -8, right: -8, top: 50, height: 7, background: text }),
        ),
        box({ marginTop: 6, fontSize: 132, lineHeight: 1.05, letterSpacing: -9, color: accent }, ORCA.poolMoney),
        box({ fontFamily: 'Familjen', fontSize: 25, color: text2 }, PREVIEW_TEXT.inPool),
      ),
    ),
    box(
      { flexDirection: 'column', gap: 8, borderTop: `1px solid ${line}`, paddingTop: 22, fontWeight: 500 },
      box({ fontSize: 29 }, ATTRIBUTION.coingecko.text),
      box({ fontSize: 25, color: text2 }, PREVIEW_TEXT.footnote),
    ),
  );
  return new ImageResponse(picture, {
    ...size,
    fonts: [
      { name: 'Familjen', data: readFileSync(join(here, 'src/app/_og/FamiljenGrotesk-Bold.ttf')), weight: 700, style: 'normal' },
      { name: 'Familjen', data: readFileSync(join(here, 'src/app/_og/FamiljenGrotesk-Medium.ttf')), weight: 500, style: 'normal' },
      { name: 'Mono', data: readFileSync(join(here, 'src/app/_og/SplineSansMono-Medium.ttf')), weight: 500, style: 'normal' },
    ],
  });
}
