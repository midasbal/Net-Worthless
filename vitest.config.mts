import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

const dir = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const require = createRequire(import.meta.url);

// Offline suite: recorded fixtures only, no network (roadmap rule X8: well under a minute).
export default defineConfig({
  resolve: {
    alias: {
      '@core': dir('./src/core'),
      '@server': dir('./src/server'),
      '@client': dir('./src/client'),
      '@ui': dir('./src/ui'),
      // `server-only` throws unless the react-server condition applies; the package ships an empty module for exactly that case.
      'server-only': join(dirname(require.resolve('server-only')), 'empty.js'),
    },
  },
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts', 'src/**/*.test.ts'],
    exclude: ['node_modules/**', 'test/live/**'],
  },
});
