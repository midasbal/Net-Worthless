/** A visible way to stop moving things (WCAG 2.2.2), with no script: a checkbox the stylesheet reads. It goes before what it pauses. */
export function PauseControl({ id, pause, play }: { readonly id: string; readonly pause: string; readonly play: string }) {
  return (
    <>
      <input type="checkbox" id={id} className="lp-pause" />
      <label htmlFor={id} className="lp-pause-label">
        <span className="lp-pause-off">{pause}</span>
        <span className="lp-pause-on">{play}</span>
      </label>
    </>
  );
}
