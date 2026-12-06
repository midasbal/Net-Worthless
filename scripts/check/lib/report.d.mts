export interface Finding {
  guard: string;
  rule: string;
  file: string;
  line?: number;
  message: string;
}
export interface CheckResult {
  findings: Finding[];
  notes?: string[];
}
export function finding(guard: string, rule: string, file: string, message: string, line?: number): Finding;
export function format(f: Finding): string;
export function repoRoot(): string;
export function runCli(metaUrl: string, name: string, check: (root: string) => Promise<CheckResult>): Promise<void>;
export function sorted(findings: Finding[]): Finding[];
