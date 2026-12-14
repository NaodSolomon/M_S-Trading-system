// MC-AUDIT-001 diagnostic (audit only, never imported by the application).
// Controlled OCR experiments on image fixtures. Production code is only read, never changed:
//   A  page segmentation modes 3 / 4 / 6 / 11, one pass each
//   B  one PSM 3 pass, text rebuilt row by row from the word boxes (no second OCR pass)
//   C  working size: as production, 0.75x, 0.5x
//   D  simulated Telegram photo (longest side 1280 px and 800 px, JPEG) through the production reader
//   E  grayscale + global threshold before OCR; 2x upscale
//   F  what a tolerant diagnostic parser recovers from the SAME production OCR text (separates OCR from parsing)
//
//   node docs/audits/MC-AUDIT-001/diagnostics/ocr-experiments.mjs --dir <folder> --out <restricted.json> [--truth <manifest.json>]
//
// --truth is used for scoring only, after extraction; it is never given to the reader.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, extname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';

const ROOT = resolve(import.meta.dirname, '../../../..');
const RP = join(ROOT, 'services/receipt-processor');
const require = createRequire(join(RP, 'reader.mjs'));
const imp = (p) => import(pathToFileURL(p).href);
const { createReader, combine, LIMITS, sniff } = await imp(join(RP, 'reader.mjs'));
const { createCanvas, loadImage } = await imp(require.resolve('@napi-rs/canvas'));
const { createWorker, OEM } = await imp(require.resolve('tesseract.js'));
const LANG_PATH = join(dirname(require.resolve('@tesseract.js-data/eng/package.json')), '4.0.0_best_int');

const arg = (n, d) => (process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1] : d);
const DIR = resolve(arg('--dir', '.'));
const OUT = resolve(arg('--out', 'ocr-experiments.json'));
const TRUTH = arg('--truth', null);
const ms = (t0) => Math.round(performance.now() - t0);

const truth = {};
if (TRUTH) for (const r of JSON.parse(readFileSync(TRUTH, 'utf8')).runs) truth[r.filename.slice(0, 8)] = r.family_payload.document;

const worker = await createWorker('eng', OEM.LSTM_ONLY, { langPath: LANG_PATH, gzip: true, cacheMethod: 'none', logger: () => {}, errorHandler: () => {} });

function canvasOf(img, k = 1) {
  const c = createCanvas(Math.max(1, Math.round(img.width * k)), Math.max(1, Math.round(img.height * k)));
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(img, 0, 0, c.width, c.height);
  return c;
}
const prodScale = (img) => {
  const longest = Math.max(img.width, img.height);
  return longest > LIMITS.workSidePx ? LIMITS.workSidePx / longest : longest < LIMITS.minSidePx ? Math.min(3, LIMITS.minSidePx / longest) : 1;
};

async function ocr(canvas, psm) {
  await worker.setParameters({ tessedit_pageseg_mode: String(psm), tessedit_char_whitelist: '' });
  const t = performance.now();
  const { data } = await worker.recognize(canvas.toBuffer('image/png'), {}, { text: true, blocks: true });
  const words = (data.blocks ?? []).flatMap((b) => b.paragraphs.flatMap((p) => p.lines.flatMap((l) => l.words)));
  return { ms: ms(t), text: data.text, words, confidence: Math.round(data.confidence) };
}

/** B: rows rebuilt from word boxes: words whose vertical centres are within half a text height share a row. */
function rowsFromBoxes(words) {
  const ws = words.filter((w) => w.text.trim()).map((w) => ({ t: w.text, x: w.bbox.x0, cy: (w.bbox.y0 + w.bbox.y1) / 2, h: w.bbox.y1 - w.bbox.y0 }));
  ws.sort((a, b) => a.cy - b.cy);
  const rows = [];
  for (const w of ws) {
    const row = rows.at(-1);
    if (row && Math.abs(w.cy - row.cy) < Math.max(row.h, w.h) * 0.5) {
      row.words.push(w);
      row.cy = (row.cy * (row.words.length - 1) + w.cy) / row.words.length;
      row.h = Math.max(row.h, w.h);
    } else rows.push({ cy: w.cy, h: w.h, words: [w] });
  }
  return rows.map((r) => r.words.sort((a, b) => a.x - b.x).map((w) => w.t).join(' ')).join('\n');
}

function binarized(canvas) {
  const c = createCanvas(canvas.width, canvas.height);
  const ctx = c.getContext('2d');
  ctx.drawImage(canvas, 0, 0);
  const im = ctx.getImageData(0, 0, c.width, c.height);
  const d = im.data;
  const hist = new Array(256).fill(0);
  for (let i = 0; i < d.length; i += 4) {
    const g = Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]);
    d[i] = g;
    hist[g]++;
  }
  // Otsu threshold
  const total = d.length / 4;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0, wB = 0, best = 0, thr = 127;
  for (let i = 0; i < 256; i++) {
    wB += hist[i];
    if (!wB || wB === total) continue;
    sumB += i * hist[i];
    const mB = sumB / wB, mF = (sum - sumB) / (total - wB);
    const v = wB * (total - wB) * (mB - mF) ** 2;
    if (v > best) {
      best = v;
      thr = i;
    }
  }
  for (let i = 0; i < d.length; i += 4) d[i] = d[i + 1] = d[i + 2] = d[i] > thr ? 255 : 0;
  ctx.putImageData(im, 0, 0);
  return c;
}

/**
 * F: tolerant DIAGNOSTIC parser. Not a proposal for production as written: it shows what the OCR text already
 * contains. Amount: a money figure with ETB/Birr after "principal|amount|payment of|paid|sent|transferred".
 * Reference: the token after "reference|ref|transaction number|id" (optionally "is"), letters/digits/hyphens.
 * Status: a status word within 40 characters after "status".
 */
function tolerant(text) {
  const flat = text.replace(/\s+/g, ' ');
  const amt = /(?:principal|amount|payment of|paid|sent|transferred)\D{0,12}?(?:ETB|Birr)?\s*(\d{1,3}(?:,\d{3})+|\d+)\.(\d{2})/i.exec(flat);
  const ref = /(?:reference|ref\.?|transaction (?:number|id))(?:\s+(?:no\.?|number|is))?\s*[:#]?\s*([A-Z0-9][A-Z0-9-]{5,31})\b/i.exec(flat);
  const st = /status\b.{0,40}?\b(completed?|successful|success|failed|pending|reversed|cancell?ed|declined)\b/i.exec(flat);
  return { amountMinor: amt ? Number(amt[1].replace(/,/g, '')) * 100 + Number(amt[2]) : undefined, referenceRaw: ref?.[1].toUpperCase(), status: st?.[1].toLowerCase() };
}

function score(id, fields, text) {
  const t = truth[id];
  if (!t) return {};
  const tol = tolerant(text ?? '');
  return {
    amountOk: fields.amountMinor === t.amount_minor,
    amountWrong: fields.amountMinor !== undefined && fields.amountMinor !== t.amount_minor,
    statusOk: fields.status === String(t.status).toLowerCase(),
    statusWrong: fields.status !== undefined && fields.status !== String(t.status).toLowerCase(),
    referenceExtracted: fields.reference !== undefined,
    ocrHasAmount: text == null ? null : text.includes((t.amount_minor / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })),
    ocrHasReference: text == null || !t.reference ? null : text.replace(/\s+/g, ' ').includes(t.reference),
    ocrHasStatus: text == null ? null : new RegExp(`\\b${t.status}\\b`, 'i').test(text),
    tolerantAmountOk: tol.amountMinor === t.amount_minor,
    tolerantReferenceOk: !!t.reference && tol.referenceRaw === t.reference,
    tolerantReferenceRead: tol.referenceRaw ?? null,
    tolerantStatusOk: tol.status === String(t.status).toLowerCase(),
  };
}

const files = readdirSync(DIR).filter((f) => ['.png', '.jpg', '.jpeg', '.webp'].includes(extname(f).toLowerCase())).sort();
const production = await createReader();
const results = [];
for (const f of files) {
  const id = f.slice(0, 8);
  const bytes = new Uint8Array(readFileSync(join(DIR, f)));
  if (!sniff(bytes)) continue;
  const img = await loadImage(bytes);
  const k = prodScale(img);
  const base = canvasOf(img, k);
  const row = { id, file: f, px: `${img.width}x${img.height}`, scale: k, variants: {} };
  const put = (name, r, text) => (row.variants[name] = { ms: r.ms, confidence: r.confidence, fields: combine(text, null), ...score(id, combine(text, null), text), text });

  // A
  let psm3;
  for (const psm of [3, 4, 6, 11]) {
    const r = await ocr(base, psm);
    if (psm === 3) psm3 = r;
    put(`A_psm${psm}`, r, r.text);
  }
  // B (re-uses the PSM 3 words: zero extra OCR time)
  put('B_psm3_rows_from_boxes', { ms: psm3.ms, confidence: psm3.confidence }, rowsFromBoxes(psm3.words));
  // C
  for (const s of [0.75, 0.5]) {
    const r = await ocr(canvasOf(img, k * s), 3);
    put(`C_scale${s}`, r, r.text);
  }
  // E
  let r = await ocr(binarized(base), 3);
  put('E_gray_otsu', r, r.text);
  r = await ocr(canvasOf(img, Math.min(2, 4000 / Math.max(img.width, img.height))), 3);
  put('E_upscale2x', r, r.text);
  // D: through the production reader, as Telegram would deliver a photo
  for (const [name, side, q] of [['D_tgphoto1280_q87', 1280, 87], ['D_tgphoto800_q80', 800, 80]]) {
    const kk = Math.min(1, side / Math.max(img.width, img.height));
    const jpg = new Uint8Array(await canvasOf(img, kk).encode('jpeg', q));
    const t = performance.now();
    const res = await production.read(jpg);
    const fields = res.ok ? res.fields : {};
    row.variants[name] = { ms: ms(t), bytes: jpg.length, px: `${Math.round(img.width * kk)}x${Math.round(img.height * kk)}`, fields, error: res.ok ? undefined : res.error, ...score(id, fields, null) };
  }
  const t = performance.now();
  const res = await production.read(bytes);
  row.variants.D_original_file = { ms: ms(t), bytes: bytes.length, fields: res.ok ? res.fields : {}, error: res.ok ? undefined : res.error, ...score(id, res.ok ? res.fields : {}, null) };
  results.push(row);
  console.log(id, Object.entries(row.variants).map(([n, v]) => `${n.split('_')[0]}${n.includes('psm') ? n.match(/psm\d+/)[0] : ''}:${v.ms}ms/${Object.keys(v.fields).length}f`).join(' '));
}
await production.close();
await worker.terminate();
writeFileSync(OUT, JSON.stringify({ generated: new Date().toISOString(), dir: DIR, results }, null, 1));
console.log(`wrote ${OUT}`);
