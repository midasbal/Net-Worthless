export function scanHistory(lines: AsyncIterable<string>): Promise<{ commit: string; file: string; rule: string }[]>;
