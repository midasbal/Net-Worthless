'use client';

// The left panel's pile answers the pointer: the card under it lifts and straightens while its neighbours give way (landing.css),
// and the pile tilts a little toward the pointer. A tap does the same, and a second tap or one elsewhere lets go. Transforms set
// from script are not style attributes, so the Content-Security-Policy applies unchanged. Under reduced motion nothing tilts.
import { useEffect, useRef, type ReactNode } from 'react';

/** The most the pile turns, in degrees, at the panel's edge. */
const TILT = 6;

export function LivelyPile({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const root = panel.current;
    const pile = root?.querySelector('ul');
    if (!root || !pile) return;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)');
    const cards = [...pile.querySelectorAll<HTMLElement>('li')];
    let touch = false;

    const lift = (card: HTMLElement | null) => {
      for (const other of cards) other.toggleAttribute('data-up', other === card);
    };
    const level = () => {
      pile.style.removeProperty('--rx');
      pile.style.removeProperty('--ry');
    };
    const tilt = (event: MouseEvent) => {
      if (still.matches) return;
      const box = root.getBoundingClientRect();
      const across = (event.clientX - box.left) / box.width - 0.5;
      const down = (event.clientY - box.top) / box.height - 0.5;
      pile.style.setProperty('--rx', `${(-down * TILT).toFixed(2)}deg`);
      pile.style.setProperty('--ry', `${(across * TILT).toFixed(2)}deg`);
    };
    const cardOf = (target: EventTarget | null) => (target instanceof Element ? (cards.find((card) => card.contains(target)) ?? null) : null);

    const onDown = (event: PointerEvent) => {
      touch = event.pointerType === 'touch';
    };
    const onMove = (event: PointerEvent) => {
      if (event.pointerType !== 'touch') tilt(event);
    };
    const onOver = (event: PointerEvent) => {
      if (event.pointerType !== 'touch') lift(cardOf(event.target));
    };
    const onLeave = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return;
      lift(null);
      level();
    };
    // A tap, which the browser reports only when the finger did not scroll.
    const onClick = (event: MouseEvent) => {
      if (!touch) return;
      const card = cardOf(event.target);
      if (!card || card.hasAttribute('data-up')) {
        lift(null);
        level();
      } else {
        lift(card);
        tilt(event);
      }
    };
    const onElsewhere = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.contains(event.target)) {
        lift(null);
        level();
      }
    };

    root.addEventListener('pointerdown', onDown);
    root.addEventListener('pointermove', onMove);
    root.addEventListener('pointerover', onOver);
    root.addEventListener('pointerleave', onLeave);
    root.addEventListener('click', onClick);
    document.addEventListener('pointerdown', onElsewhere);
    return () => {
      root.removeEventListener('pointerdown', onDown);
      root.removeEventListener('pointermove', onMove);
      root.removeEventListener('pointerover', onOver);
      root.removeEventListener('pointerleave', onLeave);
      root.removeEventListener('click', onClick);
      document.removeEventListener('pointerdown', onElsewhere);
    };
  }, []);

  return (
    <div className="lp-today" ref={panel} data-reveal>
      <p className="lp-panel-label">{label}</p>
      <ul>{children}</ul>
    </div>
  );
}
