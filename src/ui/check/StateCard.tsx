// One state of the app as a designed screen: a drawn mark, one statement, one supporting line, what there is to show, and the
// next thing to do.
import type { ReactNode } from 'react';

import { Dots } from '../landing/Dots';
import { Icon, type IconName } from '../landing/Icon';
import { Mark } from '../landing/Mark';

export type Tone = 'calm' | 'care' | 'refused';

interface Props {
  /** Unique on the page: it names the card's dot grid and its title. */
  readonly id: string;
  readonly tone: Tone;
  readonly icon: IconName;
  /** A string, or three parts with the word to highlight in the middle. */
  readonly title: string | readonly [string, string, string];
  /** 1 where the card is the screen, 2 inside one. */
  readonly level?: 1 | 2;
  readonly line?: string | null;
  readonly children?: ReactNode;
  readonly actions?: ReactNode;
  /** The card stands where the headline figures stood: it takes their height on a wide screen, so nothing below moves. */
  readonly standsIn?: boolean;
}

export function StateCard({ id, tone, icon, title, level = 2, line, children, actions, standsIn = false }: Props) {
  const Heading = level === 1 ? 'h1' : 'h2';
  return (
    <section className="st" data-tone={tone} data-stands-in={standsIn ? '' : undefined} aria-labelledby={`${id}-h`}>
      <Dots id={`${id}-dots`} />
      <span className="st-mark" aria-hidden="true">
        <Icon name={icon} />
      </span>
      <Heading className="st-title" id={`${id}-h`}>
        {typeof title === 'string' ? title : <Mark heading={title} />}
      </Heading>
      {line && <p className="st-line">{line}</p>}
      {children}
      {actions && <div className="st-actions">{actions}</div>}
    </section>
  );
}
