// Produces apps/worker/public/dist/ (gitignored): self-hosted browser libraries for on-device receipt reading
// (tesseract.js OCR, pdf.js, jsQR) plus the receipt extractor bundled from packages/domain.
// Runs before `dev`, `dev:live` and `build` of apps/worker; `npm run vendor` runs it alone.
// Nothing here is imported by the Worker: Cloudflare static assets serve these files directly.
import { cpSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const nm = join(root, 'node_modules');
const out = join(root, 'apps', 'worker', 'public', 'dist');

// [source relative to node_modules, destination relative to public/dist]
const FILES = [
  ['tesseract.js/dist/tesseract.esm.min.js', 'tesseract/tesseract.esm.min.js'],
  ['tesseract.js/dist/worker.min.js', 'tesseract/worker.min.js'],
  ['tesseract.js/LICENSE.md', 'tesseract/LICENSE-tesseract.js.md'],
  // LSTM-only cores (the OEM we use); the worker picks one by WebAssembly SIMD support. Wasm is embedded.
  ['tesseract.js-core/tesseract-core-lstm.wasm.js', 'tesseract/tesseract-core-lstm.wasm.js'],
  ['tesseract.js-core/tesseract-core-simd-lstm.wasm.js', 'tesseract/tesseract-core-simd-lstm.wasm.js'],
  ['tesseract.js-core/tesseract-core-relaxedsimd-lstm.wasm.js', 'tesseract/tesseract-core-relaxedsimd-lstm.wasm.js'],
  ['tesseract.js-core/LICENSE', 'tesseract/LICENSE-tesseract.js-core'],
  ['@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz', 'tesseract/lang/eng.traineddata.gz'],
  ['pdfjs-dist/build/pdf.min.mjs', 'pdfjs/pdf.min.mjs'],
  ['pdfjs-dist/build/pdf.worker.min.mjs', 'pdfjs/pdf.worker.min.mjs'],
  ['pdfjs-dist/LICENSE', 'pdfjs/LICENSE'],
  // Image decoders only. quickjs (the PDF JavaScript sandbox) is deliberately not shipped.
  ...['openjpeg.wasm', 'openjpeg_nowasm_fallback.js', 'jbig2.wasm', 'jbig2_nowasm_fallback.js', 'qcms_bg.wasm', 'LICENSE_OPENJPEG', 'LICENSE_PDFJS_OPENJPEG', 'LICENSE_JBIG2', 'LICENSE_PDFJS_JBIG2', 'LICENSE_QCMS', 'LICENSE_PDFJS_QCMS'].map(
    (f) => [`pdfjs-dist/wasm/${f}`, `pdfjs/wasm/${f}`],
  ),
  ['jsqr/dist/jsQR.js', 'jsqr/jsQR.js'],
  ['jsqr/LICENSE', 'jsqr/LICENSE'],
];

const missing = FILES.filter(([src]) => !existsSync(join(nm, src))).map(([src]) => src);
if (missing.length) {
  console.error(`vendor-receipts: missing ${missing.join(', ')}. Run \`npm ci\` first.`);
  process.exit(1);
}
rmSync(out, { recursive: true, force: true });
for (const [src, dest] of FILES) {
  mkdirSync(dirname(join(out, dest)), { recursive: true });
  cpSync(join(nm, src), join(out, dest));
}
// Only the two extractor entry points; tree-shaking keeps the matching rules out of the browser.
await build({
  stdin: { contents: "export { extractReceiptHints, extractReceiptDetails } from './packages/domain/src/index.ts';", resolveDir: root, loader: 'ts' },
  bundle: true,
  format: 'esm',
  minify: true,
  target: 'es2022',
  outfile: join(out, 'receipt-extract.mjs'),
  logLevel: 'warning',
});
console.log(`vendor-receipts: wrote ${FILES.length + 1} files to apps/worker/public/dist`);
