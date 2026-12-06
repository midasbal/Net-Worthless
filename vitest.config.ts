import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

const dir = (path: string) => fileURLToPath(new URL(path, import.meta.url));

// Offline suite: recorded fixtures only, no network (roadmap rule X8: well under a minute).
export default defineConfig({
  resolve: {
    alias: {
      '@core': dir('./src/core'),
      '@server': dir('./src/server'),
      '@client': dir('./src/client'),
      '@ui': dir('./src/ui'),
    },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'tests/**/*.test.ts'],
    exclude: ['node_modules/**', 'tests/live/**'],
  },
});
