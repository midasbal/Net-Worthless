import type { Metadata } from 'next';

import { LAB_TITLE } from '@core/copy/design-lab';

/** A temporary page: never indexed or followed (robots.ts also asks crawlers not to fetch it). */
export const designLabMetadata: Metadata = { title: LAB_TITLE, robots: { index: false, follow: false, nocache: true } };
