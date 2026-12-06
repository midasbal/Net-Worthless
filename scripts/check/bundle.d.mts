import type { CheckResult } from './lib/report.mjs';
export function pageChunks(next: string, routeKey: string): string[];
export function check(root: string, options?: { scanIgnored?: string[]; budgetFile?: string }): Promise<CheckResult>;
export const FORBIDDEN: { rule: string; text: string; message: string }[];
