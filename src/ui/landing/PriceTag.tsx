'use client';

// One price tag on a thread: the hero's figure struck, and what was in the pool under it. Decoration, hidden from a reader and
// never focused (the footnote beside it says the same in words). Drag it and it swings on the thread like a weight, the thread
// giving a little; let go and it settles. It sways once when first seen, for a few seconds, and is then still. Pointer events only,
// and on touch the page still scrolls under a finger (touch-action: pan-y). Under reduced motion it hangs still.
import { useEffect, useRef, type ReactNode } from 'react';

/** Degrees either way, and how far the thread gives, as a share of its length. */
const SWING = 46;
const GIVE = 0.32;

export function PriceTag({ children }: { readonly children: ReactNode }) {
  const hook = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const root = hook.current;
    const swing = root?.querySelector<HTMLElement>('.lp-swing');
    const thread = root?.querySelector<HTMLElement>('.lp-thread');
    const hung = root?.querySelector<HTMLElement>('.lp-hung');
    const tag = root?.querySelector<HTMLElement>('.lp-tag');
    if (!root || !swing || !thread || !hung || !tag) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    // Angle of the thread, stretch of the thread and the tag's own turn about its hole, each with its speed.
    const at = { angle: 0, give: 0, turn: 0 };
    const speed = { angle: 0, give: 0, turn: 0 };
    let held: { readonly id: number; readonly angle: number; readonly reach: number } | null = null;
    let frame = 0;
    let last = 0;

    const draw = () => {
      swing.style.setProperty('transform', `rotate(${at.angle.toFixed(2)}deg)`);
      thread.style.setProperty('transform', `scaleY(${(1 + at.give).toFixed(4)})`);
      hung.style.setProperty('transform', `translateY(${(at.give * thread.offsetHeight).toFixed(1)}px) rotate(${at.turn.toFixed(2)}deg)`);
    };
    const step = (now: number) => {
      const dt = Math.min(0.032, (now - last) / 1000);
      last = now;
      if (!held) {
        speed.angle += (-34 * at.angle - 2.4 * speed.angle) * dt;
        at.angle += speed.angle * dt;
        speed.give += (-190 * at.give - 11 * speed.give) * dt;
        at.give += speed.give * dt;
      }
      // The tag lags behind the thread and catches up.
      speed.turn += (-90 * (at.turn + speed.angle * 0.07) - 7 * speed.turn) * dt;
      at.turn += speed.turn * dt;
      const moving = held || Math.abs(at.angle) + Math.abs(at.turn) > 0.08 || Math.abs(speed.angle) + Math.abs(speed.turn) > 0.4 || Math.abs(at.give) > 0.001;
      if (!moving) {
        at.angle = at.give = at.turn = speed.angle = speed.give = speed.turn = 0;
        frame = 0;
      } else frame = requestAnimationFrame(step);
      draw();
    };
    const run = () => {
      if (frame !== 0) return;
      last = performance.now();
      frame = requestAnimationFrame(step);
    };

    /** The pointer as seen from the nail: its angle from straight down (clockwise, as CSS turns) and its distance. */
    const seen = (event: PointerEvent) => {
      const nail = root.getBoundingClientRect();
      const x = event.clientX - (nail.left + nail.width / 2);
      const y = event.clientY - nail.top;
      return { angle: (-Math.atan2(x, y) * 180) / Math.PI, reach: Math.hypot(x, y) };
    };
    const down = (event: PointerEvent) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      const from = seen(event);
      held = { id: event.pointerId, angle: from.angle - at.angle, reach: from.reach - at.give * thread.offsetHeight };
      tag.setPointerCapture(event.pointerId);
      run();
    };
    const move = (event: PointerEvent) => {
      if (held?.id !== event.pointerId) return;
      const to = seen(event);
      const angle = Math.max(-SWING, Math.min(SWING, to.angle - held.angle));
      const give = Math.max(-0.06, Math.min(GIVE, ((to.reach - held.reach) / thread.offsetHeight) * 0.6));
      // What it was doing when let go.
      speed.angle = Math.max(-260, Math.min(260, (angle - at.angle) * 26));
      speed.give = (give - at.give) * 18;
      at.angle = angle;
      at.give = give;
    };
    const up = (event: PointerEvent) => {
      if (held?.id !== event.pointerId) return;
      held = null;
      run();
    };
    tag.addEventListener('pointerdown', down);
    tag.addEventListener('pointermove', move);
    tag.addEventListener('pointerup', up);
    tag.addEventListener('pointercancel', up);

    const seenOnce = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        seenOnce.disconnect();
        speed.angle = 46;
        run();
      },
      { threshold: 0.6 },
    );
    seenOnce.observe(tag);

    return () => {
      seenOnce.disconnect();
      cancelAnimationFrame(frame);
      tag.removeEventListener('pointerdown', down);
      tag.removeEventListener('pointermove', move);
      tag.removeEventListener('pointerup', up);
      tag.removeEventListener('pointercancel', up);
    };
  }, []);

  return (
    <div className="lp-hook" ref={hook} aria-hidden="true">
      <i className="lp-nail" />
      <div className="lp-swing">
        <i className="lp-thread" />
        <div className="lp-hung">{children}</div>
      </div>
    </div>
  );
}
