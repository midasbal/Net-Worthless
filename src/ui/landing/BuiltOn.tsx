// The services the code uses, by name, in our type (no logo of theirs is used). The second run of names exists only to make the
// loop seamless and is hidden from a reader.
import { BUILT_TEXT } from '@core/copy/landing';

import { PauseControl } from './PauseControl';

function Names({ hidden }: { readonly hidden?: boolean }) {
  return (
    <ul aria-hidden={hidden}>
      {BUILT_TEXT.names.map((name) => (
        <li key={name}>{name}</li>
      ))}
    </ul>
  );
}

export function BuiltOn() {
  return (
    <section className="lp-built" aria-label={BUILT_TEXT.line}>
      <p>{BUILT_TEXT.line}</p>
      <PauseControl id="lp-pause-built" pause={BUILT_TEXT.pause} play={BUILT_TEXT.play} />
      <div className="lp-marquee">
        <div className="lp-track">
          <Names />
          <Names hidden />
        </div>
      </div>
    </section>
  );
}
