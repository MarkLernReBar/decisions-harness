import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';

await build({
  entryPoints: [fileURLToPath(new URL('entry.mjs', import.meta.url))],
  outfile: fileURLToPath(new URL('../sdk.js', import.meta.url)),
  format: 'iife', bundle: true, minify: true, target: 'es2020',
  banner: {js: '/* Vercel UI SDK @ui-sdk/web + @ui-sdk/core 0.1.0-beta.23. Apache-2.0. Rebuild with npm ci && npm run build in sdk-build. */'},
});
