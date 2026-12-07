import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './wrangler.jsonc' },
      miniflare: {
        bindings: {
          FIREBASE_PROJECT_ID: 'replay-test',
          TOKEN_SECRET: 'test-secret-that-is-at-least-32-characters-long',
          // Pinned so a local `.dev.vars` that turns this on cannot change what the tests see.
          INSECURE_ACCEPT_EMULATOR_TOKENS: 'false',
        },
      },
    }),
  ],
});
