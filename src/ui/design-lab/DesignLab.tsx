'use client';

// The switcher and the preview of the design options. The selection lives in the URL query (?p=&f=&w=&m=), so a combination can be
// named exactly; a change re-renders in place (history.replaceState, no navigation). Nothing about a wallet is read or written.
import { useEffect, useState } from 'react';

import { FONT_COPY, HERO_COPY, PALETTE_COPY, PANEL, WORDMARK_COPY } from '@core/copy/design-lab';

import { CHOSEN, codeOf, FONTS, HEROES, PALETTES, queryOf, ratio, RECOMMENDED, WORDMARKS, type Selection } from './options';
import { Preview } from './Preview';
import { Wordmark } from './Wordmark';

function Badge({ show, label }: { readonly show: boolean; readonly label: string }) {
  return show ? <span className="dl-rec">{label}</span> : null;
}

export function DesignLab({ initial }: { readonly initial: Selection }) {
  const [selection, setSelection] = useState(initial);
  const [open, setOpen] = useState(false);
  const [replay, setReplay] = useState(0);
  const change = (patch: Partial<Selection>) => setSelection((s) => ({ ...s, ...patch }));
  useEffect(() => {
    window.history.replaceState(null, '', queryOf(selection));
  }, [selection]);
  const code = codeOf(selection);

  return (
    <div className="dl-root">
      <aside className="dl-panel" data-open={open ? 'true' : 'false'}>
        <button type="button" className="dl-panel-toggle" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          <span>{open ? PANEL.close : PANEL.open}</span>
          <code>
            h={code.h} p={code.p} f={code.f} w={code.w} m={code.m}
          </code>
        </button>
        <div className="dl-panel-body">
          <h2 className="dl-panel-title">{PANEL.heading}</h2>
          <p className="dl-panel-intro">{PANEL.intro}</p>
          <p className="dl-panel-code">
            {PANEL.selection} <code>{queryOf(selection)}</code>
          </p>

          <fieldset>
            <legend>{PANEL.hero}</legend>
            {HEROES.map((h, i) => (
              <button key={h} type="button" className="dl-option" aria-pressed={selection.hero === h} onClick={() => change({ hero: h })}>
                <span className="dl-option-head">
                  <span className="dl-option-key">{i + 1}</span>
                  <span>{HERO_COPY[h].name}</span>
                  <Badge show={h === RECOMMENDED.hero} label={PANEL.recommended} />
                </span>
                <span className="dl-option-reason">{HERO_COPY[h].reason}</span>
              </button>
            ))}
          </fieldset>

          <fieldset>
            <legend>{PANEL.palette}</legend>
            {PALETTES.map((p, i) => (
              <button key={p.id} type="button" className="dl-option" aria-pressed={selection.palette === p.id} onClick={() => change({ palette: p.id })}>
                <span className="dl-option-head">
                  <span className="dl-option-key">{i + 1}</span>
                  <span>{PALETTE_COPY[p.id].name}</span>
                  <Badge show={p.id === RECOMMENDED.palette} label={PANEL.recommended} />
                </span>
                <span className="dl-swatches" data-palette={p.id} aria-hidden="true">
                  <i className="dl-sw-bg" />
                  <i className="dl-sw-raised" />
                  <i className="dl-sw-text" />
                  <i className="dl-sw-text2" />
                  <i className="dl-sw-text3" />
                  <i className="dl-sw-accent" />
                  <i className="dl-sw-verified" />
                  <i className="dl-sw-refused" />
                  <i className="dl-sw-warning" />
                </span>
                <span className="dl-option-reason">{PALETTE_COPY[p.id].reason}</span>
                <span className="dl-option-contrast">
                  {PANEL.contrast}: {ratio(p.text, p.bg)} / {ratio(p.text2, p.bg)} / {ratio(p.text3, p.bg)} {PANEL.passes}
                  {p.proposedText3 && ` (${p.proposedText3}: ${ratio(p.proposedText3, p.bg)}, ${PANEL.fails})`}
                </span>
              </button>
            ))}
          </fieldset>

          <fieldset>
            <legend>{PANEL.type}</legend>
            {FONTS.map((f, i) => (
              <button key={f} type="button" className="dl-option" aria-pressed={selection.font === f} onClick={() => change({ font: f })}>
                <span className="dl-option-head">
                  <span className="dl-option-key">{'abcde'[i]}</span>
                  <span className="dl-font-name" data-font={f}>
                    {FONT_COPY[f].name}
                  </span>
                  <Badge show={f === CHOSEN.font} label={PANEL.chosen} />
                </span>
                <span className="dl-option-reason">{FONT_COPY[f].reason}</span>
              </button>
            ))}
          </fieldset>

          <fieldset>
            <legend>{PANEL.wordmark}</legend>
            {WORDMARKS.map((w, i) => (
              <button key={w} type="button" className="dl-option" aria-pressed={selection.wordmark === w} onClick={() => change({ wordmark: w })}>
                <span className="dl-option-head">
                  <span className="dl-option-key">{i + 1}</span>
                  <span>{WORDMARK_COPY[w].name}</span>
                  <Badge show={w === CHOSEN.wordmark} label={PANEL.chosen} />
                </span>
                <span className="dl-option-mark" data-palette={selection.palette} data-font={selection.font}>
                  <Wordmark id={w} />
                </span>
                <span className="dl-option-reason">{WORDMARK_COPY[w].reason}</span>
              </button>
            ))}
          </fieldset>

          <fieldset>
            <legend>{PANEL.motion}</legend>
            <div className="dl-segment">
              <button type="button" aria-pressed={selection.motion} onClick={() => change({ motion: true })}>
                {PANEL.on}
              </button>
              <button type="button" aria-pressed={!selection.motion} onClick={() => change({ motion: false })}>
                {PANEL.off}
              </button>
              <button type="button" onClick={() => setReplay((n) => n + 1)}>
                {PANEL.replay}
              </button>
            </div>
            <p className="dl-reduced-note">{PANEL.reduced}</p>
          </fieldset>
        </div>
      </aside>

      <main className="dl-stage" data-palette={selection.palette} data-font={selection.font}>
        <Preview key={`${replay}-${selection.motion ? 'on' : 'off'}`} selection={selection} />
      </main>
    </div>
  );
}
