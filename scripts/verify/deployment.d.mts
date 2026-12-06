export interface VerifyRow {
  name: string;
  status: 'PASS' | 'FAIL' | 'SKIP';
  detail: string;
}
export function verifyDeployment(baseUrl: string, fetchImpl?: typeof fetch): Promise<VerifyRow[]>;
export function formatTable(rows: VerifyRow[]): string;
