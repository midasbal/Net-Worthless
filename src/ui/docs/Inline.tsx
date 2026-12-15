// The docs' small mark-up: `code` between backticks, and [words](page) or [words](repo). Everything is a text child.
import { REPOSITORY_URL } from '@core/constants';
import { isDocSlug } from '@core/copy/docs';

import { DocLink } from './DocLink';

const PIECES = /(`[^`]+`|\[[^\]]+\]\([a-z-]+\))/g;
const LINK = /^\[([^\]]+)\]\(([a-z-]+)\)$/;

export function Inline({ text }: { readonly text: string }) {
  return (
    <>
      {text.split(PIECES).map((piece, i) => {
        if (piece.length > 1 && piece.startsWith('`') && piece.endsWith('`')) return <code key={i}>{piece.slice(1, -1)}</code>;
        const link = LINK.exec(piece);
        if (!link) return piece;
        const words = link[1]!;
        const target = link[2]!;
        if (isDocSlug(target))
          return (
            <DocLink key={i} to={target}>
              {words}
            </DocLink>
          );
        return target === 'repo' ? (
          <a key={i} href={REPOSITORY_URL} target="_blank" rel="noopener noreferrer">
            {words}
          </a>
        ) : (
          words
        );
      })}
    </>
  );
}
