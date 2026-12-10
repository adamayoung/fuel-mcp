// Bundles the collector Function into collector/dist/index.js: one file with its dependencies,
// so the deployment zip needs no node_modules. Packaged by collector/package.sh.
import { build } from 'esbuild';

await build({
  entryPoints: ['src/collector/function.ts'],
  outfile: 'collector/dist/index.js',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  sourcemap: true,
  legalComments: 'none',
  logLevel: 'warning',
  // Provided by the Functions Node.js worker at run time.
  external: ['@azure/functions-core'],
});
