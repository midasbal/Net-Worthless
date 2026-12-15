'use client';

// The share card: drawn here, shown here, and handed to the reader to save or share. Nothing is uploaded. Loaded when first asked.
import { useEffect, useMemo, useRef, useState } from 'react';

import { cardFor, type CardChoices, type CardState } from '@client/card';
import type { ViewInputs } from '@client/wallet-view';
import { SHARE_TEXT } from '@core/copy/share-sheet';

import { Sheet } from '../Sheet';
import { StateCard } from '../StateCard';

import { CARD_HEIGHT, CARD_WIDTH, drawCard, type Fonts, type Palette } from './draw';

/** Twice the card's own size, so that it stays sharp where it is shown. */
const SCALE = 2;
const FILE_NAME = 'net-worthless.png';

const token = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const palette = (): Palette => ({ bg: token('--bg'), surface: token('--surface'), line: token('--line'), text: token('--text'), text2: token('--text2'), text3: token('--text3'), accent: token('--accent') });
const fonts = (): Fonts => ({ sans: token('--font-sans') || 'sans-serif', mono: token('--font-mono') || 'monospace' });

/** Our fonts, in the weights the card uses, before anything is drawn with them. */
async function loadFonts({ sans, mono }: Fonts): Promise<void> {
  await Promise.all([`400 20px ${sans}`, `600 40px ${sans}`, `700 34px ${sans}`, `400 20px ${mono}`, `500 40px ${mono}`].map((font) => document.fonts.load(font)));
}

const asBlob = (canvas: HTMLCanvasElement) => new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));

interface Props {
  readonly inputs: ViewInputs | null;
  readonly choices: Omit<CardChoices, 'showAddress'>;
  readonly onClose: () => void;
}

export function ShareSheet({ inputs, choices, onClose }: Props) {
  const [showAddress, setShowAddress] = useState(false);
  // The figures are those on screen when the sheet was opened: a card does not change under the reader's hand.
  const [frozen] = useState(inputs);
  const state: CardState = useMemo(() => cardFor(frozen, { ...choices, showAddress }), [frozen, choices, showAddress]);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [drawn, setDrawn] = useState<'drawing' | 'drawn' | 'failed'>('drawing');
  const [said, setSaid] = useState<{ readonly text: string; readonly copyable?: string } | null>(null);

  useEffect(() => {
    if (state.kind !== 'card') return;
    let current = true;
    const family = fonts();
    void loadFonts(family)
      .catch(() => {})
      .then(() => {
        const context = canvas.current?.getContext('2d');
        if (!current || !context) return current ? setDrawn('failed') : undefined;
        context.setTransform(SCALE, 0, 0, SCALE, 0, 0);
        drawCard(context, state, palette(), family);
        setDrawn('drawn');
      });
    return () => {
      current = false;
    };
  }, [state]);

  const post = state.kind === 'card' ? SHARE_TEXT.post(state.card.headline?.text ?? state.card.reclaimed?.text ?? '', state.card.canonicalAddress, state.card.coingecko ? `${state.card.coingecko.text}: ${state.card.coingecko.url}` : null, state.card.jupiter) : '';

  const file = async (): Promise<File | null> => {
    const blob = canvas.current ? await asBlob(canvas.current) : null;
    return blob ? new File([blob], FILE_NAME, { type: 'image/png' }) : null;
  };
  const download = async () => {
    const image = await file();
    if (!image) return setSaid({ text: SHARE_TEXT.drawFailed });
    const url = URL.createObjectURL(image);
    const link = document.createElement('a');
    link.href = url;
    link.download = FILE_NAME;
    link.click();
    // Freed once the browser has had the click.
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };
  const share = async () => {
    const image = await file();
    if (!image) return setSaid({ text: SHARE_TEXT.drawFailed });
    try {
      await navigator.share({ files: [image], text: post });
    } catch (error) {
      // Closing the system's own panel is a choice, not a failure.
      if (!(error instanceof DOMException && error.name === 'AbortError')) setSaid({ text: SHARE_TEXT.shareFailed });
    }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(post);
      setSaid({ text: SHARE_TEXT.copied });
    } catch {
      setSaid({ text: SHARE_TEXT.copyFailed, copyable: post });
    }
  };
  const canShare = typeof navigator !== 'undefined' && typeof navigator.canShare === 'function' && navigator.canShare({ files: [new File([], FILE_NAME, { type: 'image/png' })] });
  const ready = state.kind === 'card' && drawn === 'drawn';

  return (
    <Sheet
      id="ck-share"
      title={SHARE_TEXT.title}
      closeLabel={SHARE_TEXT.close}
      onClose={onClose}
      {...(state.kind === 'card'
        ? {
            footer: (
              <>
                <button type="button" className="btn btn-primary" onClick={() => ready && void download()} aria-disabled={!ready}>
                  {SHARE_TEXT.download}
                </button>
                {canShare && (
                  <button type="button" className="btn" onClick={() => ready && void share()} aria-disabled={!ready}>
                    {SHARE_TEXT.share}
                  </button>
                )}
                <button type="button" className="btn" onClick={() => void copy()}>
                  {SHARE_TEXT.copy}
                </button>
              </>
            ),
          }
        : {})}
    >
      {state.kind === 'none' ? (
        <StateCard id="ck-nocard" tone="care" icon="clock" title={SHARE_TEXT.none[state.why].title} line={SHARE_TEXT.none[state.why].line} />
      ) : (
        <>
          <canvas ref={canvas} className="sh-card" width={CARD_WIDTH * SCALE} height={CARD_HEIGHT * SCALE} role="img" aria-label={SHARE_TEXT.preview(state.card.lines.join('. '))} />
          {drawn !== 'drawn' && <p className="ck-note">{drawn === 'failed' ? SHARE_TEXT.drawFailed : SHARE_TEXT.drawing}</p>}
          {state.card.addressOffered ? (
            <label className="sh-option">
              <input type="checkbox" checked={showAddress} onChange={(event) => setShowAddress(event.target.checked)} />
              <span>{SHARE_TEXT.address}</span>
            </label>
          ) : (
            <p className="ck-note">{SHARE_TEXT.addressLater}</p>
          )}
          <p className="ck-note">{SHARE_TEXT.nothingSent}</p>
          <p className="sh-said" role="status">
            {said?.text}
          </p>
          {said?.copyable !== undefined && <textarea className="sh-text" readOnly rows={5} value={said.copyable} aria-label={SHARE_TEXT.copy} onFocus={(event) => event.target.select()} />}
        </>
      )}
    </Sheet>
  );
}
