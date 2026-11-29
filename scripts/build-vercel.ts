// Produce a Vercel Build Output API v3 bundle in .vercel/output:
//   static/          the built web app (served from Vercel's CDN)
//   functions/api.func  one Node function for every /api/* route
//   config.json      routing: /api/* -> function, files, SPA fallback
// Vercel uses .vercel/output as-is, so there's no framework guessing.

import { build } from 'esbuild';
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';

const out = '.vercel/output';
rmSync(out, { recursive: true, force: true });
mkdirSync(`${out}/functions/api.func`, { recursive: true });

cpSync('web/dist', `${out}/static`, { recursive: true });

await build({
  entryPoints: ['server/vercel.ts'],
  outfile: `${out}/functions/api.func/index.mjs`,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  minify: true,
  sourcemap: 'linked',
  // Bundled CommonJS deps may call require(); give ESM output a real one.
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  logLevel: 'warning',
});

writeFileSync(
  `${out}/functions/api.func/.vc-config.json`,
  JSON.stringify({
    runtime: 'nodejs24.x',
    handler: 'index.mjs',
    launcherType: 'Nodejs',
    shouldAddHelpers: false,
    supportsResponseStreaming: true,
    maxDuration: 300,
  }, null, 2),
);

writeFileSync(
  `${out}/config.json`,
  JSON.stringify({
    version: 3,
    routes: [
      { src: '^/api/(.*)$', dest: '/api?__path=/api/$1' },
      { src: '^/assets/(.*)$', headers: { 'cache-control': 'public, max-age=31536000, immutable' }, continue: true },
      { handle: 'filesystem' },
      { src: '^/(.*)$', dest: '/index.html' },
    ],
  }, null, 2),
);

console.log(`vercel build output written to ${out}`);
