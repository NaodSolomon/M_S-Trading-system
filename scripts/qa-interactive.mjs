// npm run qa:interactive [-- options]: the isolated receipt / payment-verification QA controller (MC-INTEGRATION-006C).
// Bundles tests/qa/cli.ts (TypeScript, reusing the test helpers) into node_modules/.cache and runs it. The receipt
// processor files stay external so the reader can still locate its isolated child process. TEST-ONLY, local only.
import { build } from 'esbuild';
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outfile = join(root, 'node_modules', '.cache', 'mc-qa', 'cli.mjs');
mkdirSync(dirname(outfile), { recursive: true });
await build({
  entryPoints: [join(root, 'tests', 'qa', 'cli.ts')],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  logLevel: 'warning',
  // The only import.meta use in the bundled code: tests/helpers/d1.ts locating the migrations and seed.
  define: { 'import.meta.dirname': JSON.stringify(join(root, 'tests', 'helpers')) },
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  plugins: [
    {
      name: 'receipt-processor-external',
      setup(b) {
        b.onResolve({ filter: /receipt-processor\/[^/]+\.mjs$/ }, (a) => ({ path: pathToFileURL(resolve(a.resolveDir, a.path)).href, external: true }));
      },
    },
  ],
});
process.chdir(root);
await import(pathToFileURL(outfile).href);
