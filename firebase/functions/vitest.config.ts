import path from 'node:path';
import { defineConfig } from 'vitest/config';

// The suites clear Firestore, so they only run inside `firebase emulators:exec`, never against emulators left running.
if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_AUTH_EMULATOR_HOST) {
  throw new Error('Run these tests with "pnpm test", which starts emulators of their own.');
}

export default defineConfig({
  resolve: {
    alias: {
      '@replay/shared': path.resolve(import.meta.dirname, '../../packages/shared/src/index.ts'),
      '@replay/pipeline': path.resolve(import.meta.dirname, '../../packages/pipeline/src/index.ts'),
      '@replay/vision': path.resolve(import.meta.dirname, '../../packages/vision/src/index.ts'),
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
