'use client';

// The movement of the first two sections, and the statement's rows. The page is complete without it. On a large screen this script
// marks the story ready, and the stage is then
// pinned by CSS (position: sticky in a taller box) and this script only reads how far the page has scrolled and sets the time of
// paused Web Animations: the page scrolls as it always does, and nothing listens to the wheel. On smaller screens the statement's
// figures are struck once, when it comes into view. Under reduced motion nothing moves. Web Animations and class-free data
// attributes set from script are not style attributes, so the Content-Security-Policy applies unchanged.
import { useEffect, useRef, type ReactNode } from 'react';

/** The same conditions as the pinned layout in landing.css. */
const PINNED = '(min-width: 1024px) and (min-height: 640px) and (prefers-reduced-motion: no-preference)';
const STILL = '(prefers-reduced-motion: reduce)';
/** Wide enough for the evidence to open in the card's drawer, where hovering a row moves nothing. */
const DRAWER = '(min-width: 900px)';

const DURATION = 1000;
/** The highlight before it has swept in: the block off to the left, its ink held still inside it (Mark.tsx). */
const MARK_AWAY = { transform: 'translateX(-101%)' };
const INK_AWAY = { transform: 'translateX(101%)' };

interface Scene {
  /** 0 at the top of the story, 1 when the statement is complete. */
  readonly seek: (progress: number) => void;
  readonly end: () => void;
}

const all = (root: Element, selector: string) => [...root.querySelectorAll<HTMLElement>(selector)];
const one = (root: Element, selector: string) => root.querySelector<HTMLElement>(selector);

/** Keyframes that hold `from` until `start`, reach `to` at `stop` and hold it. */
const between = (start: number, stop: number, from: Keyframe, to: Keyframe): Keyframe[] => [
  { offset: 0, ...from },
  { offset: start, ...from },
  { offset: stop, ...to, easing: 'linear' },
  { offset: 1, ...to },
];

function scrubbed(root: HTMLElement): Scene {
  const animations: Animation[] = [];
  const add = (element: Element | null | undefined, frames: Keyframe[]) => {
    if (!element) return;
    const animation = element.animate(frames, { duration: DURATION, fill: 'both' });
    animation.pause();
    animations.push(animation);
  };
  const rows = all(root, '[data-row]');
  const first = rows[0];

  // Where the two struck figures go is measured before anything is moved.
  const travel = (fly: HTMLElement | null, target: HTMLElement | null | undefined, sizeOf: HTMLElement | null | undefined) => {
    if (!fly || !target || !sizeOf) return null;
    const from = sizeOf.getBoundingClientRect();
    const to = target.getBoundingClientRect();
    const box = fly.getBoundingClientRect();
    const scale = to.width / from.width;
    // The box scales about its own top left corner; the figure inside it must land on the target.
    const x = to.left - box.left - (from.left - box.left) * scale;
    const y = to.top + to.height / 2 - box.top - (from.top - box.top + from.height / 2) * scale;
    return `translate(${x}px, ${y}px) scale(${scale})`;
  };
  const oldFly = one(root, '[data-fly="old"]');
  const realFly = one(root, '[data-fly="real"]');
  const listedCell = first ? one(first, '[data-listed]') : null;
  const realCell = first ? one(first, '[data-real-figure]') : null;
  const oldTo = travel(oldFly, listedCell, oldFly?.querySelector<HTMLElement>('.lp-old-num'));
  const realTo = travel(realFly, realCell, realFly?.querySelector<HTMLElement>('.lp-new'));
  const tops = rows.map((row) => row.offsetTop);
  const bottom = rows.length > 0 ? rows[rows.length - 1]!.offsetTop + rows[rows.length - 1]!.offsetHeight : 0;

  for (const element of all(root, '[data-fade]')) add(element, between(0.02, 0.13, { opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(-36px)' }));
  add(one(root, '.lp-statement-text'), between(0.16, 0.32, { opacity: 0, transform: 'translateY(32px)' }, { opacity: 1, transform: 'none' }));
  // The highlight sweeps behind its word once the heading is in.
  add(one(root, '.lp-statement .lp-mark-mover'), between(0.34, 0.45, MARK_AWAY, { transform: 'none' }));
  add(one(root, '.lp-statement .lp-mark-ink'), between(0.34, 0.45, INK_AWAY, { transform: 'none' }));
  // The view widens: the card comes in close on its first row and draws back to the whole wallet.
  add(one(root, '[data-card]'), between(0.13, 0.31, { opacity: 0, transform: 'scale(1.1)' }, { opacity: 1, transform: 'none' }));

  for (const [fly, to] of [
    [oldFly, oldTo],
    [realFly, realTo],
  ] as const) {
    if (!fly || !to) continue;
    add(fly, [
      { offset: 0, transform: 'none', opacity: 1 },
      { offset: 0.07, transform: 'none', opacity: 1, easing: 'cubic-bezier(0.55, 0, 0.2, 1)' },
      { offset: 0.36, transform: to, opacity: 1 },
      { offset: 0.37, transform: to, opacity: 0 },
      { offset: 1, transform: to, opacity: 0 },
    ]);
  }
  // The first row's own figures, and their notes, take over where the travelling ones arrive.
  add(first ? one(first, '.lp-listed') : null, between(0.355, 0.365, { opacity: 0 }, { opacity: 1 }));
  add(first ? one(first, '[data-real]') : null, between(0.355, 0.365, { opacity: 0 }, { opacity: 1 }));

  rows.slice(1).forEach((row, i) => {
    const start = 0.44 + i * 0.072;
    add(one(row, '[data-strike]'), between(start, start + 0.045, { transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }));
    add(one(row, '[data-real]'), between(start + 0.025, start + 0.07, { opacity: 0, transform: 'translateX(-10px)' }, { opacity: 1, transform: 'none' }));
  });
  add(one(root, '.lp-scan'), [
    { offset: 0, opacity: 0, transform: `translateY(${tops[1] ?? 0}px)` },
    { offset: 0.4, opacity: 0, transform: `translateY(${tops[1] ?? 0}px)` },
    { offset: 0.43, opacity: 1, transform: `translateY(${tops[1] ?? 0}px)` },
    { offset: 0.87, opacity: 1, transform: `translateY(${bottom}px)` },
    { offset: 0.92, opacity: 0, transform: `translateY(${bottom}px)` },
    { offset: 1, opacity: 0, transform: `translateY(${bottom}px)` },
  ]);

  return {
    seek: (progress) => {
      for (const animation of animations) animation.currentTime = progress * (DURATION - 0.01);
    },
    end: () => {
      for (const animation of animations) animation.cancel();
    },
  };
}

/** Small screens: the highlight sweeps once, when the heading comes into view. */
function sweepOnce(root: HTMLElement): () => void {
  const heading = one(root, '.lp-statement h2');
  if (!heading || typeof IntersectionObserver === 'undefined') return () => {};
  const timing: KeyframeAnimationOptions = { duration: 700, delay: 200, fill: 'backwards', easing: 'cubic-bezier(0.7, 0, 0.2, 1)' };
  const animations = [
    one(heading, '.lp-mark-mover')?.animate([MARK_AWAY, { transform: 'none' }], timing),
    one(heading, '.lp-mark-ink')?.animate([INK_AWAY, { transform: 'none' }], timing),
  ].filter((a): a is Animation => a !== undefined);
  for (const animation of animations) animation.pause();
  const observer = new IntersectionObserver(
    (entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      for (const animation of animations) animation.play();
    },
    { rootMargin: '0px 0px -12% 0px' },
  );
  observer.observe(heading);
  return () => {
    observer.disconnect();
    for (const animation of animations) animation.cancel();
  };
}

/** Small screens: each row's listed value is struck and answered once, one after another, when the card is in view. */
function once(root: HTMLElement): () => void {
  const card = one(root, '[data-card]');
  if (!card || typeof IntersectionObserver === 'undefined') return () => {};
  const animations: Animation[] = [];
  const add = (element: Element | null, frames: Keyframe[], delay: number) => {
    if (!element) return;
    const animation = element.animate(frames, { duration: 420, delay, fill: 'backwards', easing: 'ease-out' });
    animation.pause();
    animations.push(animation);
  };
  all(root, '[data-row]').forEach((row, i) => {
    add(one(row, '[data-strike]'), [{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }], i * 240);
    add(one(row, '[data-real]'), [{ opacity: 0, transform: 'translateX(-10px)' }, { opacity: 1, transform: 'none' }], i * 240 + 180);
  });
  const observer = new IntersectionObserver(
    (entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      for (const animation of animations) animation.play();
    },
    { threshold: 0.35 },
  );
  observer.observe(card);
  return () => {
    observer.disconnect();
    for (const animation of animations) animation.cancel();
  };
}

export function StoryMotion({ children }: { readonly children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const root = box.current;
    if (!root) return;
    const pinned = window.matchMedia(PINNED);
    const still = window.matchMedia(STILL);
    let stop: () => void = () => {};
    let progress = 0;

    // The pinned layout, which hides the statement until it is scrolled to, is taken only now that this script runs, and only
    // while the visitor is still at the top: without it, or later, the statement simply stands below the first screen.
    const takeStage = () => {
      if (pinned.matches && !still.matches && window.scrollY < window.innerHeight * 0.5) root.dataset['ready'] = '';
    };
    takeStage();

    const distance = () => Math.max(1, root.offsetHeight - window.innerHeight);
    const top = () => root.getBoundingClientRect().top + window.scrollY;

    const start = () => {
      stop();
      delete root.dataset['phase'];
      if (still.matches) {
        stop = () => {};
        return;
      }
      takeStage();
      if (!pinned.matches || root.dataset['ready'] === undefined) {
        const rowsOnce = once(root);
        const markOnce = sweepOnce(root);
        stop = () => {
          rowsOnce();
          markOnce();
        };
        return;
      }
      const scene = scrubbed(root);
      let frame = 0;
      const apply = () => {
        frame = 0;
        progress = Math.min(1, Math.max(0, -root.getBoundingClientRect().top / distance()));
        scene.seek(progress);
        root.dataset['phase'] = progress < 0.18 ? 'hero' : progress < 0.34 ? 'between' : 'statement';
      };
      const onScroll = () => {
        if (frame === 0) frame = requestAnimationFrame(apply);
      };
      window.addEventListener('scroll', onScroll, { passive: true });
      apply();
      stop = () => {
        window.removeEventListener('scroll', onScroll);
        cancelAnimationFrame(frame);
        scene.end();
      };
    };

    // ---- the rows: open on hover, focus or tap; one at a time ---------------------------------------------------------------
    const rows = all(root, '[data-row]');
    const open = (row: HTMLElement | null) => {
      for (const other of rows) {
        const on = other === row;
        if (on) other.dataset['open'] = '';
        else delete other.dataset['open'];
        other.querySelector('button')?.setAttribute('aria-expanded', String(on));
      }
    };
    const rowOf = (target: EventTarget | null) => (target instanceof Element ? target.closest<HTMLElement>('[data-row]') : null);
    const headerOf = (target: EventTarget | null) => (target instanceof Element && target.closest('[data-row] > button') ? rowOf(target) : null);
    let wasOpen = false;
    const onPointerDown = (event: PointerEvent) => {
      wasOpen = headerOf(event.target)?.dataset['open'] !== undefined;
    };
    const onClick = (event: MouseEvent) => {
      const row = headerOf(event.target);
      if (!row) return;
      // A click from the keyboard has no pointer behind it.
      const shut = event.detail === 0 ? row.dataset['open'] !== undefined : wasOpen;
      open(shut ? null : row);
    };
    const onPointerOver = (event: PointerEvent) => {
      const row = rowOf(event.target);
      if (row && event.pointerType === 'mouse' && window.matchMedia(DRAWER).matches) open(row);
    };
    const onFocus = (event: FocusEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (root.dataset['phase'] !== undefined) {
        // Keyboard focus on a part the scroll position has not reached, or has left: go to it.
        if (target.closest('[data-statement]') && progress < 0.9) window.scrollTo({ top: top() + distance(), behavior: 'auto' });
        else if (target.closest('.lp-hero') && progress > 0.1) window.scrollTo({ top: 0, behavior: 'auto' });
      }
      const row = headerOf(target);
      if (row && target.matches(':focus-visible')) open(row);
    };

    root.addEventListener('pointerdown', onPointerDown);
    root.addEventListener('click', onClick);
    root.addEventListener('pointerover', onPointerOver);
    root.addEventListener('focusin', onFocus);

    let resize = 0;
    const onResize = () => {
      window.clearTimeout(resize);
      resize = window.setTimeout(start, 150);
    };
    // Measured after the fonts are in, so the travelling figures land exactly.
    let live = true;
    void document.fonts.ready.then(() => {
      if (!live) return;
      start();
      window.addEventListener('resize', onResize);
    });
    pinned.addEventListener('change', start);
    still.addEventListener('change', start);

    return () => {
      live = false;
      stop();
      window.clearTimeout(resize);
      window.removeEventListener('resize', onResize);
      pinned.removeEventListener('change', start);
      still.removeEventListener('change', start);
      root.removeEventListener('pointerdown', onPointerDown);
      root.removeEventListener('click', onClick);
      root.removeEventListener('pointerover', onPointerOver);
      root.removeEventListener('focusin', onFocus);
    };
  }, []);

  return (
    <div className="lp-story" ref={box}>
      {children}
    </div>
  );
}
