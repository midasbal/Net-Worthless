'use client';

// The hanging price tags: decoration, hidden from a reader and never focused. A tag can be dragged sideways; let go, it swings
// back like a weight on a string. Pointer events only, and on touch the page still scrolls under a finger (touch-action: pan-y).
import { useEffect, useRef, type ReactNode } from 'react';

const LIMIT = 38;

export function TagPlay({ children }: { readonly children: ReactNode }) {
  const rail = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const root = rail.current;
    if (!root) return;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)');
    const stops: (() => void)[] = [];

    for (const tag of root.querySelectorAll<HTMLElement>('[data-tag]')) {
      let angle = 0;
      let speed = 0;
      let held: number | null = null;
      let from = 0;
      let frame = 0;
      let last = 0;
      const draw = () => tag.style.setProperty('transform', `rotate(${angle.toFixed(2)}deg)`);
      const settle = (now: number) => {
        const step = Math.min(0.032, (now - last) / 1000);
        last = now;
        speed += (-62 * angle - 2.6 * speed) * step;
        angle += speed * step;
        if (Math.abs(angle) < 0.05 && Math.abs(speed) < 0.2) {
          angle = 0;
          frame = 0;
        } else frame = requestAnimationFrame(settle);
        draw();
      };
      const down = (event: PointerEvent) => {
        if (still.matches || (event.pointerType === 'mouse' && event.button !== 0)) return;
        held = event.pointerId;
        from = event.clientX + angle * 3;
        cancelAnimationFrame(frame);
        frame = 0;
        tag.setPointerCapture(event.pointerId);
      };
      const move = (event: PointerEvent) => {
        if (held !== event.pointerId) return;
        const next = Math.max(-LIMIT, Math.min(LIMIT, (from - event.clientX) / 3));
        speed = (next - angle) * 12;
        angle = next;
        draw();
      };
      const up = (event: PointerEvent) => {
        if (held !== event.pointerId) return;
        held = null;
        last = performance.now();
        frame = requestAnimationFrame(settle);
      };
      tag.addEventListener('pointerdown', down);
      tag.addEventListener('pointermove', move);
      tag.addEventListener('pointerup', up);
      tag.addEventListener('pointercancel', up);
      stops.push(() => {
        cancelAnimationFrame(frame);
        tag.removeEventListener('pointerdown', down);
        tag.removeEventListener('pointermove', move);
        tag.removeEventListener('pointerup', up);
        tag.removeEventListener('pointercancel', up);
      });
    }
    return () => stops.forEach((stop) => stop());
  }, []);

  return (
    <div className="lp-rail" ref={rail} aria-hidden="true">
      {children}
    </div>
  );
}
