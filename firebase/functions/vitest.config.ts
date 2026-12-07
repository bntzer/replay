import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@replay/shared': path.resolve(import.meta.dirname, '../../packages/shared/src/index.ts'),
      '@replay/pipeline': path.resolve(import.meta.dirname, '../../packages/pipeline/src/index.ts'),
    },
  },
  test: {
    include: ['test/**/*.test.ts'],
    // Both suites share one set of emulators.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
