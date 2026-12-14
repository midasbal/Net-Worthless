// The temporary design preview (planning/DESIGN_OPTIONS.md): not linked from anywhere, never indexed, removed once the design is
// chosen. The selection is read from the query on the server, so a shared combination renders as named on first paint.
import { DesignLab } from '@ui/design-lab/DesignLab';
import { selectionFrom } from '@ui/design-lab/options';
import '@ui/design-lab/design-lab.css';

import { fontVariables } from './fonts';
import { designLabMetadata } from './metadata';

export const metadata = designLabMetadata;

export default async function DesignLabPage({ searchParams }: { searchParams: Promise<{ [key: string]: string | string[] | undefined }> }) {
  return (
    <div className={fontVariables}>
      <DesignLab initial={selectionFrom(await searchParams)} />
    </div>
  );
}
