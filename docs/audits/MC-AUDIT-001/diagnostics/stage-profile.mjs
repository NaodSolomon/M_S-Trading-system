// MC-AUDIT-001 diagnostic (audit only, never imported by the application).
// Re-runs the receipt reader's steps one by one, with the same libraries, parameters and order as
// services/receipt-processor/reader.mjs at commit 9bc8c6e, and records what each step costs and contributes.
// It then reads the same file with the production reader and checks that both give the same fields, so the trace
// is known to describe production behaviour.
//
//   node docs/audits/MC-AUDIT-001/diagnostics/stage-profile.mjs --dir <folder> --out <restricted.json> [--only id,id]
//
// The output contains raw OCR text: write it only to a restricted, git-ignored folder.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, extname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';

const ROOT = resolve(import.meta.dirname, '../../../..');
const RP = join(ROOT, 'services/receipt-processor');
const require = createRequire(join(RP, 'reader.mjs'));
const imp = (p) => import(pathToFileURL(p).href);
const { createReader, combine, LIMITS, sniff, imageSize } = await imp(join(RP, 'reader.mjs'));
const { createCanvas, loadImage } = await imp(require.resolve('@napi-rs/canvas'));
const jsQR = (await imp(require.resolve('jsqr'))).default;
const { createWorker, OEM } = await imp(require.resolve('tesseract.js'));
const pdfjs = await imp(join(dirname(require.resolve('pdfjs-dist/package.json')), 'legacy/build/pdf.mjs'));
const LANG_PATH = join(dirname(require.resolve('@tesseract.js-data/eng/package.json')), '4.0.0_best_int');
const FONT_PATH = join(dirname(require.resolve('pdfjs-dist/package.json')), 'standard_fonts') + '/';

const arg = (n, d) => (process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1] : d);
const DIR = resolve(arg('--dir', '.'));
const OUT = resolve(arg('--out', 'stage-profile.json'));
const ONLY = arg('--only', '')?.split(',').filter(Boolean);

const ms = (t0) => Math.round(performance.now() - t0);
const found = (f) => !!(f.reference && f.amountMinor);
const nkeys = (f) => Object.keys(f).length;

function whiteCanvas(w, h) {
  const c = createCanvas(Math.max(1, Math.round(w)), Math.max(1, Math.round(h)));
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  return { c, ctx };
}
function rotated(src, deg) {
  const swap = deg % 180 !== 0;
  const { c, ctx } = whiteCanvas(swap ? src.height : src.width, swap ? src.width : src.height);
  ctx.translate(c.width / 2, c.height / 2);
  ctx.rotate((deg * Math.PI) / 180);
  ctx.drawImage(src, -src.width / 2, -src.height / 2);
  return c;
}
function qrOf(canvas) {
  const { data, width, height } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
  return jsQR(data, width, height, { inversionAttempts: 'attemptBoth' })?.data || null;
}

let t0 = performance.now();
const worker = await createWorker('eng', OEM.LSTM_ONLY, { langPath: LANG_PATH, gzip: true, cacheMethod: 'none', logger: () => {}, errorHandler: () => {} });
const workerLoadMs = ms(t0);

/** One OCR pass, timed in its two parts: PNG re-encode of the canvas (what production sends) and recognition. */
async function pass(name, canvas, psm, qr) {
  let t = performance.now();
  const png = canvas.toBuffer('image/png');
  const encodeMs = ms(t);
  await worker.setParameters({ tessedit_pageseg_mode: String(psm), tessedit_char_whitelist: '' });
  t = performance.now();
  const { data } = await worker.recognize(png, {}, { text: true, blocks: true });
  const recognizeMs = ms(t);
  const words = (data.blocks ?? []).flatMap((b) => b.paragraphs.flatMap((p) => p.lines.flatMap((l) => l.words)));
  const fields = combine(data.text, qr);
  return { name, psm, encodeMs, recognizeMs, confidence: data.confidence, words: words.length, chars: data.text.length, fields, text: data.text, _words: words, _canvas: canvas };
}

async function traceImage(bytes, type) {
  const out = { kind: 'image', stages: {}, passes: [] };
  const size = imageSize(bytes, type);
  out.sourcePx = size;
  let t = performance.now();
  const img = await loadImage(bytes);
  const longest = Math.max(img.width, img.height);
  const k = longest > LIMITS.workSidePx ? LIMITS.workSidePx / longest : longest < LIMITS.minSidePx ? Math.min(3, LIMITS.minSidePx / longest) : 1;
  const { c, ctx } = whiteCanvas(img.width * k, img.height * k);
  ctx.drawImage(img, 0, 0, c.width, c.height);
  out.stages.decodeScaleMs = ms(t);
  out.scale = Number(k.toFixed(3));
  out.workPx = { w: c.width, h: c.height };
  t = performance.now();
  const qr = qrOf(c);
  out.stages.qrMs = ms(t);
  out.qr = qr ? 'present' : null;
  let best = await pass('page(psm3)', c, 3, qr);
  out.passes.push(best);
  if (!found(best.fields)) {
    const r = await pass('rows(psm4)', c, 4, qr);
    out.passes.push(r);
    if (nkeys(r.fields) > nkeys(best.fields)) best = r;
  }
  for (const deg of [90, 270, 180]) {
    if (found(best.fields)) break;
    const r = await pass(`rot${deg}(psm3)`, rotated(c, deg), 3, qr);
    out.passes.push(r);
    if (nkeys(r.fields) > nkeys(best.fields)) best = r;
  }
  out.chosenPass = best.name;
  out.fields = best.fields;
  return out;
}

async function tracePdf(bytes) {
  const out = { kind: 'pdf', stages: {}, passes: [] };
  let t = performance.now();
  const task = pdfjs.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false, enableXfa: false, disableFontFace: true, useSystemFonts: false, standardFontDataUrl: FONT_PATH, maxImageSize: 16_000_000, disableAutoFetch: true, stopAtErrors: false, verbosity: 0 });
  try {
    const pdf = await task.promise;
    out.pages = pdf.numPages;
    if (pdf.numPages > LIMITS.pdfMaxPages) return { ...out, error: 'unsupported' };
    const pages = [];
    for (let p = 1; p <= Math.min(pdf.numPages, LIMITS.pdfReadPages); p++) pages.push(await pdf.getPage(p));
    let text = '';
    for (const page of pages) {
      const { items } = await page.getTextContent();
      text += items.map((i) => (i.str ?? '') + (i.hasEOL ? '\n' : ' ')).join('') + '\n';
    }
    out.stages.pdfTextMs = ms(t);
    const hasText = (text.match(/[A-Za-z0-9]/g) ?? []).length >= 20;
    out.hasTextLayer = hasText;
    out.textLayer = text;
    let qr = null;
    const ocr = [];
    t = performance.now();
    let renderOnly = 0;
    for (const page of hasText ? pages.slice(0, 1) : pages) {
      const tr = performance.now();
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: Math.min(3, LIMITS.workSidePx / Math.max(base.width, base.height)) });
      const { c, ctx } = whiteCanvas(viewport.width, viewport.height);
      await page.render({ canvasContext: ctx, canvas: c, viewport, annotationMode: pdfjs.AnnotationMode.DISABLE }).promise;
      qr ??= qrOf(c);
      renderOnly += ms(tr);
      out.workPx = { w: c.width, h: c.height };
      if (!hasText) ocr.push(await pass('page(psm3)', c, 3, qr));
    }
    out.stages.renderQrMs = renderOnly;
    out.qr = qr ? 'present' : null;
    out.passes.push(...ocr);
    let fields = combine(hasText ? text : ocr.map((p) => p.text).join('\n'), qr);
    if (!hasText && !found(fields)) {
      const rows = [];
      for (const pg of ocr) rows.push(await pass('rows(psm4)', pg._canvas, 4, qr));
      out.passes.push(...rows);
      const f2 = combine(rows.map((x) => x.text).join('\n'), qr);
      if (nkeys(f2) > nkeys(fields)) fields = f2;
    }
    out.fields = fields;
    return out;
  } catch (e) {
    return { ...out, error: e?.name === 'PasswordException' ? 'encrypted' : 'malformed' };
  } finally {
    await task.destroy().catch(() => {});
  }
}

const strip = (o) => ({ ...o, passes: o.passes?.map(({ _words, _canvas, ...p }) => p) });
const files = readdirSync(DIR).filter((f) => ['.png', '.jpg', '.jpeg', '.webp', '.pdf'].includes(extname(f).toLowerCase())).sort();
const production = await createReader();
const results = [];
for (const f of files) {
  const id = f.slice(0, 8);
  if (ONLY?.length && !ONLY.includes(id) && !ONLY.includes(f.replace(extname(f), ''))) continue;
  const bytes = new Uint8Array(readFileSync(join(DIR, f)));
  const type = sniff(bytes);
  const tAll = performance.now();
  let trace;
  try {
    trace = type === 'pdf' ? await tracePdf(bytes) : type ? await traceImage(bytes, type) : { error: 'unsupported' };
  } catch (e) {
    trace = { error: `trace:${e?.name}` };
  }
  const traceMs = ms(tAll);
  const tp = performance.now();
  const prod = await production.read(bytes);
  const prodWallMs = ms(tp);
  // checkReference only adds `uncertain`; everything else must match the trace.
  const prodFields = Object.fromEntries(Object.entries(prod.ok ? prod.fields : {}).filter(([k]) => k !== 'uncertain'));
  const same = prod.ok ? JSON.stringify(Object.entries(prodFields).sort()) === JSON.stringify(Object.entries(trace.fields ?? {}).sort()) : !trace.fields || !nkeys(trace.fields);
  results.push({ id, file: f, bytes: bytes.length, type, traceMs, ...strip(trace), production: { ok: prod.ok, fields: prod.ok ? prod.fields : undefined, error: prod.ok ? undefined : prod.error, timingsMs: prod.timingsMs, wallMs: prodWallMs }, traceMatchesProduction: same });
  const ocrMs = (trace.passes ?? []).reduce((s, p) => s + p.encodeMs + p.recognizeMs, 0);
  console.log(`${id} ${String(type).padEnd(4)} passes=${(trace.passes ?? []).length} ocr=${ocrMs}ms prod=${prodWallMs}ms match=${same} fields=${Object.keys(trace.fields ?? {}).join(',') || (trace.error ?? '-')}`);
}
await production.close();
await worker.terminate();
writeFileSync(OUT, JSON.stringify({ generated: new Date().toISOString(), node: process.version, workerLoadMs, dir: DIR, results }, null, 1));
console.log(`wrote ${OUT} (${results.length} files, worker load ${workerLoadMs} ms)`);
