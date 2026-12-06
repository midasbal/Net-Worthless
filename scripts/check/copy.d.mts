import type { CheckResult } from './lib/report.mjs';
export const ATTRIBUTION: { text: string; url: string };
export function check(root: string, options?: Record<string, never>): Promise<CheckResult>;
