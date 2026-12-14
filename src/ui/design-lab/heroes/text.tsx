// The hero's words, shared by every concept: the pill, the headline (lines from the right), the body with its key words in the
// accent (from the left), the two buttons and the safety line. The last headline line carries the accent and a hand-drawn line.
import { HERO } from '@core/copy/design-lab';

export const enter = (motion: boolean, classes: string): string => (motion ? classes : '');

export function Pill({ motion }: { readonly motion: boolean }) {
  return (
    <p className={`dl-pill ${enter(motion, 'dl-from-left dl-d0')}`}>
      <span aria-hidden="true" className="dl-dot" />
      {HERO.pill}
    </p>
  );
}

/** A line drawn by hand under a word: two strokes, stretched to the word's width, revealed from its left end. */
export function Underline() {
  return (
    <span className="dl-underline" aria-hidden="true">
      <svg viewBox="0 0 300 22" preserveAspectRatio="none" focusable="false">
        <path d="M3 13 C 46 7, 101 15, 158 9 S 262 6, 297 11" />
        <path d="M44 18 C 108 13, 190 17, 268 13" />
      </svg>
    </span>
  );
}

export function Worthless({ motion, delay }: { readonly motion: boolean; readonly delay: string }) {
  return (
    <span className={`dl-line ${enter(motion, `dl-from-right ${delay}`)}`}>
      <span className="dl-accent">
        {HERO.headline[2]}
        <Underline />
      </span>
    </span>
  );
}

export function Headline({ motion }: { readonly motion: boolean }) {
  return (
    <h1 className={motion ? 'dl-h1 dl-draws' : 'dl-h1'}>
      <span className={`dl-line ${enter(motion, 'dl-from-right dl-d1')}`}>{HERO.headline[0]}</span>{' '}
      <span className={`dl-line ${enter(motion, 'dl-from-right dl-d2')}`}>{HERO.headline[1]}</span>{' '}
      <Worthless motion={motion} delay="dl-d3" />
    </h1>
  );
}

export function Body({ motion }: { readonly motion: boolean }) {
  return (
    <p className={`dl-body ${enter(motion, 'dl-from-left dl-d3')}`}>
      {HERO.body.map((part) =>
        'key' in part ? (
          <em key={part.text} className="dl-key">
            {part.text}
          </em>
        ) : (
          part.text
        ),
      )}
    </p>
  );
}

export function Actions({ motion }: { readonly motion: boolean }) {
  return (
    <>
      <div className={`dl-actions ${enter(motion, 'dl-from-left dl-d4')}`}>
        <button type="button" className="dl-button dl-button-primary">
          {HERO.primary}
        </button>
        <button type="button" className="dl-button dl-button-quiet">
          {HERO.secondary}
        </button>
      </div>
      <p className={`dl-safety ${enter(motion, 'dl-from-left dl-d5')}`}>{HERO.safety}</p>
    </>
  );
}
