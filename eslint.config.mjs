import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTypescript from 'eslint-config-next/typescript';
import boundaries from 'eslint-plugin-boundaries';

// Layer rule (roadmap R0.1): core imports nothing from the other layers; client never imports server;
// server never imports client or ui. `server-only` (imported in every src/server file) is the second, build-time guard.
const layers = {
  core: ['server', 'client', 'ui', 'app'],
  client: ['server', 'app'],
  ui: ['server', 'app'],
  server: ['client', 'ui', 'app'],
};

export default defineConfig([
  ...nextVitals,
  ...nextTypescript,
  globalIgnores(['.next/**', 'out/**', 'build/**', 'coverage/**', 'next-env.d.ts', '.raw-capture/**']),
  {
    files: ['src/**/*.{ts,tsx}'],
    plugins: { boundaries },
    settings: {
      'import/resolver': { typescript: { project: './tsconfig.json' } },
      'boundaries/elements': [
        { type: 'core', pattern: 'src/core' },
        { type: 'server', pattern: 'src/server' },
        { type: 'client', pattern: 'src/client' },
        { type: 'ui', pattern: 'src/ui' },
        { type: 'app', pattern: 'src/app' },
      ],
    },
    rules: {
      'boundaries/dependencies': [
        'error',
        {
          default: 'allow',
          policies: Object.entries(layers).map(([from, forbidden]) => ({
            from: { element: { type: from } },
            disallow: { to: { element: { types: forbidden } } },
            message: `The ${from} layer must not import from: ${forbidden.join(', ')}.`,
          })),
        },
      ],
    },
  },
]);
