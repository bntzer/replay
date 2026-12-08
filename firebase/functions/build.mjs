// Bundles the functions into one file so the deployed package has no workspace
// dependencies. Cloud Build installs everything else from package.json, which is why
// the pipeline's own dependencies are listed there too.
import { build } from 'esbuild';

await build({
  // Paths below are relative to this file, wherever the script is run from.
  absWorkingDir: import.meta.dirname,
  entryPoints: ['src/index.ts'],
  outfile: 'lib/index.js',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  packages: 'external',
  // `packages: external` would leave the workspace import in place, so inline it.
  alias: {
    '@replay/shared': '../../packages/shared/src/index.ts',
    '@replay/pipeline': '../../packages/pipeline/src/index.ts',
    '@replay/vision': '../../packages/vision/src/index.ts',
  },
  sourcemap: true,
  logLevel: 'info',
});
