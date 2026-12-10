export function run(options: { readonly key: string | undefined; readonly fetchImpl?: typeof fetch }): Promise<{ readonly lines: string[]; readonly code: number }>;
