// The files under src/app/api/ are the whole server surface: this is the list (planning/R08_DESIGN.md a), and each file sends
// every HTTP method to its one handler, so a wrong method gets our typed 405 and not Next's empty one.
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..', 'src', 'app', 'api');
const EXPECTED = ['cg/listings', 'cg/pool-ohlcv', 'cg/sol-price', 'cg/token-info', 'cg/token-pools', 'cg/tokens', 'health', 'jup/build', 'rpc', 'send'];

function routeFolders(dir: string, prefix = ''): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (!statSync(path).isDirectory()) return name === 'route.ts' ? [prefix.replace(/\/$/, '')] : [`UNEXPECTED FILE ${prefix}${name}`];
    return routeFolders(path, `${prefix}${name}/`);
  });
}

describe('the server surface', () => {
  it('is exactly the planned routes, nothing else', () => {
    expect(routeFolders(ROOT).sort()).toEqual(EXPECTED);
  });

  it.each(EXPECTED)('%s routes every method to one handler and is never prerendered', async (route) => {
    const file = (await import(`../src/app/api/${route}/route`)) as Record<string, unknown>;
    for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) expect(typeof file[method], `${route} ${method}`).toBe('function');
    expect(file['dynamic']).toBe('force-dynamic');
    expect(file['maxDuration']).toBe(60);
    expect(Object.keys(file).sort()).toEqual(['DELETE', 'GET', 'OPTIONS', 'PATCH', 'POST', 'PUT', 'dynamic', 'maxDuration']);
  });
});
