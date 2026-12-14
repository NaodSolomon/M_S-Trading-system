// MC-AUDIT-001 diagnostic (audit only). The reader re-encodes the working canvas to PNG before every OCR pass
// (reader.mjs ocr(): canvas.toBuffer('image/png')). This measures that cost against a JPEG hand-off and checks
// whether the recognised text changes.   node encode-cost.mjs <image> [<image> ...]
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';

const RP = join(resolve(import.meta.dirname, '../../../..'), 'services/receipt-processor');
const require = createRequire(join(RP, 'reader.mjs'));
const imp = (p) => import(pathToFileURL(p).href);
const { createCanvas, loadImage } = await imp(require.resolve('@napi-rs/canvas'));
const { createWorker, OEM } = await imp(require.resolve('tesseract.js'));
const worker = await createWorker('eng', OEM.LSTM_ONLY, { langPath: join(dirname(require.resolve('@tesseract.js-data/eng/package.json')), '4.0.0_best_int'), gzip: true, cacheMethod: 'none', logger: () => {}, errorHandler: () => {} });
const time = async (fn) => {
  const t = performance.now();
  const v = await fn();
  return [Math.round(performance.now() - t), v];
};
for (const f of process.argv.slice(2)) {
  const img = await loadImage(readFileSync(f));
  const c = createCanvas(img.width, img.height);
  c.getContext('2d').drawImage(img, 0, 0);
  const out = { px: `${img.width}x${img.height}` };
  let base;
  for (const [name, enc] of [['png', () => c.toBuffer('image/png')], ['jpeg95', () => c.toBuffer('image/jpeg', 95)]]) {
    const [encMs, buf] = await time(enc);
    const [recMs, r] = await time(() => worker.recognize(buf));
    base ??= r.data.text;
    out[name] = { encodeMs: encMs, kb: Math.round(buf.length / 1024), recognizeMs: recMs, sameTextAsPng: r.data.text === base };
  }
  console.log(JSON.stringify(out));
}
await worker.terminate();
