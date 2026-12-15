// A run under way: the stages the executor reports and no others, with what the wallet is being asked for while it asks.
import type { RunStage } from '@client/executor';
import { CLOSE_SCREEN } from '@core/copy/close-screen';

import { Icon } from '../../landing/Icon';

const STAGES = ['planning', 'simulating', 'awaiting-signature', 'sending', 'confirming'] as const;

export function RunPanel({ stage, request }: { readonly stage: RunStage; readonly request: string | null }) {
  const at = STAGES.indexOf(stage as (typeof STAGES)[number]);
  return (
    <div className="sh-run">
      <ol className="sh-stages">
        {STAGES.map((one, i) => (
          <li key={one} data-state={i < at ? 'done' : i === at ? 'now' : 'next'} aria-current={i === at ? 'step' : undefined}>
            <span className="ck-step-mark" aria-hidden="true">
              {i < at && <Icon name="tick" />}
            </span>
            <span>{CLOSE_SCREEN.stages[one]}</span>
          </li>
        ))}
      </ol>
      {/* Held whether or not the wallet is being asked, so that the line below never jumps. */}
      <p className="sh-request" data-empty={request === null ? '' : undefined}>
        {request}
      </p>
      <p className="ck-note">{CLOSE_SCREEN.keepOpen}</p>
    </div>
  );
}
