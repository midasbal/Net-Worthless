import type { CheckResult } from './lib/report.mjs';
export function check(root: string, options?: { scanIgnored?: string[] }): Promise<CheckResult>;
export function scanText(text: string, file: string, allowed?: Set<string>): { rule: string; line: number; message: string }[];
export function scanName(rel: string): { rule: string; message: string }[];
export function allowedSet(): Set<string>;
