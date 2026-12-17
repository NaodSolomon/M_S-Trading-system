// Receipt reader for native Telegram attachments (WO-071..075, reworked in MC-INTEGRATION-007C). Runs on the processor
// machine only, in memory: bytes in, permitted payment fields out. Nothing is written to disk (tesseract cacheMethod
// 'none', no temp files; PaddleOCR gets PNG bytes over a pipe) and no network calls are made (local models only).
// QR content is untrusted text: never opened, fetched or navigated to; it only feeds the extractor.
// Results are suggestions: they never authorize a payment. Engine (WO-196): OCR_ENGINE = tesseract (default),
// paddle or hybrid; the measured trade-offs are in docs/evidence/mc-integration-007c/ocr-benchmark/.
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import jsQR from 'jsqr';
import { createWorker, OEM } from 'tesseract.js';
import { LIMITS } from './limits.mjs';
import { createPaddle } from './paddle.mjs';
import { imageSize, sniff } from './sniff.mjs';
import { currencyEvidence, permittedFields, readerFields } from './fields.mjs';

export { imageSize, sniff, permittedFields };

const require = createRequire(import.meta.url);
const { extractCbeReceiptText, extractReceipt, resolveCbeReference } = await import(pathToFileURL(require.resolve('@mc/domain')).href);
// MC-FINAL-PAYMENT-010 (WO-05): an official CBE receipt (profile 'cbe-receipt', merchant enrichment only) also gets the CBE
// reading of the same text: the FT reference and the receipt number stay separate. Never part of a customer result.
const withProfile = (job, fields, text) => (job.profile === 'cbe-receipt' && typeof text === 'string' ? { ...fields, cbe: extractCbeReceiptText(text) } : fields);
const pdfjs = await import(pathToFileURL(join(dirname(require.resolve('pdfjs-dist/package.json')), 'legacy/build/pdf.mjs')).href);
const LANG_PATH = join(dirname(require.resolve('@tesseract.js-data/eng/package.json')), '4.0.0_best_int');
const FONT_PATH = join(dirname(require.resolve('pdfjs-dist/package.json')), 'standard_fonts') + '/';

export { LIMITS };
export const ENGINES = ['tesseract', 'paddle', 'hybrid'];

export class ReadError extends Error {
  constructor(code) {
    super(code);
    this.code = code; // matches the Worker's receiptResult error enum
  }
}

// OCR misreads 0/O and 1/I/L; those alone are not a real disagreement with the (exact) QR reference.
const confusable = (ref) => ref.replace(/O/g, '0').replace(/[IL]/g, '1');

/**
 * Text or document + optional QR text -> permitted fields. When text and QR name different references, the customer
 * types the reference. With `diagnostic`, also records the reference candidates (never sent to the Worker).
 */
export function combine(input, qr, diagnostic = null) {
  const plain = typeof input === 'string' ? input : (input?.lines ?? []).map((l) => l.text).join('\n');
  // MC-FINAL-RELEASE-012 (WO-03): a CBE receipt number / invoice id beside the one FT reference is not a second reference.
  const fromText = resolveCbeReference(extractReceipt(input ?? ''), plain);
  const fromQr = qr ? extractReceipt(String(qr).slice(0, 2000)) : null;
  const { candidates, reasons: textReasons, ...fields } = fromText;
  const reasons = new Set(textReasons);
  if (fromQr?.reference) {
    fields.qrReference = fromQr.reference;
    if (fromText.reference && confusable(fromText.reference) !== confusable(fromQr.reference)) {
      fields.conflict = true;
      reasons.add('reference_conflict');
    } else {
      fields.reference = fromQr.reference; // exact where OCR may be noisy
      reasons.delete('no_reference');
      reasons.delete('reference_unsupported_format');
    }
  }
  fields.provider ??= fromQr?.provider;
  if (fields.provider) reasons.delete('provider_unknown');
  // A QR naming another provider than the text: no silent choice.
  if (fromQr?.provider && fromText.provider && fromQr.provider !== fromText.provider) {
    fields.conflict = true;
    reasons.add('reference_conflict');
  }
  if (diagnostic) diagnostic.candidates = [...candidates, ...(fromQr?.candidates ?? []).map((c) => ({ ...c, source: `qr_${c.source}` }))];
  // 007F: currency evidence from the same text (the parser's own `currency` only ever says ETB); internal, see fields.mjs.
  return readerFields({ ...fields, currency: currencyEvidence(plain), reasons: [...reasons] });
}

/**
 * MC-037P: telebirr's PDF receipt QR ("scan to verify") is base64 of a hex string of a binary record; the transaction number
 * (the printed Invoice No.) sits in it as tag 0x00, length 0x0A, then its 10 characters. Returns those exact characters when
 * exactly one such field exists, else null. Never repaired. shortcut: layout read from one genuine receipt (telebirr does not
 * document it); a different layout returns null (the reference is then checked without the QR); recheck on more samples.
 */
export function telebirrQrReference(qr) {
  if (typeof qr !== 'string' || !/^[A-Za-z0-9+/]{16,400}={0,2}$/.test(qr)) return null;
  const hex = Buffer.from(qr, 'base64').toString('latin1');
  if (!/^(?:[0-9a-fA-F]{2})+$/.test(hex)) return null;
  const rec = Buffer.from(hex, 'hex');
  const refs = [];
  for (let i = 0; i + 12 <= rec.length; i++) {
    const value = rec.subarray(i + 2, i + 12).toString('latin1');
    if (rec[i] === 0x00 && rec[i + 1] === 0x0a && /^[A-Z0-9]{10}$/.test(value)) refs.push(value);
  }
  return refs.length === 1 ? refs[0] : null;
}
/** 10-character letter/digit tokens of a local OCR text (candidates for corroborating a QR reference; never a reference themselves). */
export const tenCharTokens = (text) => [...new Set(String(text ?? '').toUpperCase().split(/[^A-Z0-9]+/).filter((t) => t.length === 10))];

const withTimeout = (p, ms) => {
  let t;
  return Promise.race([p, new Promise((_, rej) => (t = setTimeout(() => rej(new ReadError('timeout')), ms)))]).finally(() => clearTimeout(t));
};

function whiteCanvas(w, h) {
  const c = createCanvas(Math.max(1, Math.round(w)), Math.max(1, Math.round(h)));
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; // transparent PNG screenshots OCR badly on black
  ctx.fillRect(0, 0, c.width, c.height);
  return { c, ctx };
}

function qrOf(canvas) {
  const { data, width, height } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
  return jsQR(data, width, height, { inversionAttempts: 'attemptBoth' })?.data || null;
}

function rotated(src, deg) {
  const swap = deg % 180 !== 0;
  const { c, ctx } = whiteCanvas(swap ? src.height : src.width, swap ? src.width : src.height);
  ctx.translate(c.width / 2, c.height / 2);
  ctx.rotate((deg * Math.PI) / 180);
  ctx.drawImage(src, -src.width / 2, -src.height / 2);
  return c;
}

/** Light text on a dark screen (dark mode): mean luminance of a coarse grid below 100 of 255. */
export function isDark(canvas) {
  const s = createCanvas(32, 32);
  s.getContext('2d').drawImage(canvas, 0, 0, 32, 32);
  const { data } = s.getContext('2d').getImageData(0, 0, 32, 32);
  let sum = 0;
  for (let i = 0; i < data.length; i += 4) sum += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  return sum / (data.length / 4) < 100;
}

function inverted(src) {
  const { c, ctx } = whiteCanvas(src.width, src.height);
  ctx.drawImage(src, 0, 0);
  const img = ctx.getImageData(0, 0, c.width, c.height);
  for (let i = 0; i < img.data.length; i += 4) for (let j = 0; j < 3; j++) img.data[i + j] = 255 - img.data[i + j];
  ctx.putImageData(img, 0, 0);
  return c;
}

const found = (f) => !!(f.reference && f.amountMinor);
const fieldCount = (f) => Object.keys(f).filter((k) => !['reasons', 'conflict', 'uncertain', 'currency'].includes(k)).length;
// Tesseract page segmentation: 6 = one uniform block (tesseract.js's own default), 8 = one word. Whitelist only for the
// word pass. 007C (MC-REC-018): the page mode used to be 6 for a worker's first job and 3 (automatic layout) after the
// first word check reset it, so results depended on job history. Fixed at 6, measured against 3 on the same sets:
// identical fields on sets A/S/B, character error 0.06 vs 0.26 (A), and the 32-case acceptance 15 exact / 0 incorrect
// vs 14 exact / 1 incorrect (R04 payer digits read 6678 for 5678 in mode 3).
const PAGE_PARAMS = { tessedit_pageseg_mode: '6', tessedit_char_whitelist: '' };
const WORD_PARAMS = { tessedit_pageseg_mode: '8', tessedit_char_whitelist: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789' };
// MC-REC-006: automatic layout (3) can read a two-column label/value screen as all labels, then all values. 007C: the
// line boxes are put back into rows (layoutLines), so this second pass in single-column mode (4) now runs only when
// the first pass still misses the reference or the amount on a page with side-by-side text.
const ROW_PARAMS = { tessedit_pageseg_mode: '4' };
/** The reading with more fields; the first one on a tie. */
const better = (a, b) => (fieldCount(b.fields) > fieldCount(a.fields) ? b : a);
// AUD-05: retry rotated copies only when the upright reading is itself poor. Measured (MC-AUDIT-001, synthetic and
// fictional screens): upright first passes scored 80 or more, pages read the wrong way round 47 or less.
// shortcut: threshold tuned on synthetic screens only; re-check on genuine receipts (MC-REC-003).
const MIN_UPRIGHT_CONFIDENCE = 60;
// 007C: a PaddleOCR line below this recognition score never yields an automatic reference (PP-OCRv5 mobile scores;
// the 20 stress-set references scored 0.966 to 1.000, lowest S11 rotated 180°). Not comparable with Tesseract confidences.
const PADDLE_MIN_SCORE = 0.9;

/** Tesseract lines -> document lines with boxes (page coordinates). */
function tessLines(data) {
  const lines = (data.blocks ?? []).flatMap((b) => b.paragraphs.flatMap((p) => p.lines));
  return lines.map((l) => ({ text: l.text.replace(/\n$/, ''), page: 1, box: l.bbox, confidence: l.confidence }));
}

/**
 * 007C (WO-155): a page read sideways. Words of 4+ characters are wider than tall when upright; when most of them are
 * taller than wide the text runs vertically, whatever confidence Tesseract reports (synthetic stress case S10:
 * confidence above the upright threshold, amount lost).
 */
export function sideways(words) {
  const long = words.filter((w) => w.text.replace(/[^A-Za-z0-9]/g, '').length >= 4);
  if (long.length < 3) return false;
  return long.filter((w) => w.bbox.y1 - w.bbox.y0 > 1.3 * (w.bbox.x1 - w.bbox.x0)).length > long.length / 2;
}

/**
 * AUD-05: rows rebuilt from word boxes (words whose vertical centres lie within half a text height share a row, left
 * to right). The extractor now builds rows from line boxes itself (layoutLines); this stays for the reader tests.
 */
export function rowsFromWords(words) {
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
/** Side-by-side text (a two-column screen): two words on one row with more than a third of the page between them. */
function twoColumn(page) {
  const ws = page.words.filter((w) => w.text.trim());
  const gap = page.canvas.width / 3;
  return ws.some((a) => ws.some((b) => Math.abs(a.bbox.y0 + a.bbox.y1 - b.bbox.y0 - b.bbox.y1) < a.bbox.y1 - a.bbox.y0 && b.bbox.x0 - a.bbox.x1 > gap));
}

const readingOf = (page) => ({ engine: page.engine, lines: page.lines });

/**
 * One reader per processor: a single reused tesseract worker (loading it costs ~0.4 s and ~80 MB) and, for the paddle
 * and hybrid engines, one PaddleOCR sidecar process (models loaded once). read() is not re-entrant; the processor
 * handles one job at a time.
 */
export async function createReader({ jobMs = LIMITS.jobMs, engine = process.env.OCR_ENGINE || 'tesseract', diagnostics = false, invertDark = false, paddle: paddleOpts } = {}) {
  if (!ENGINES.includes(engine)) throw new Error(`OCR_ENGINE must be one of ${ENGINES.join(', ')}`);
  const paddle = engine === 'tesseract' ? null : createPaddle(paddleOpts);
  // The worker is held as a promise so a reset during loading also terminates the late-arriving worker.
  let worker = null;
  const ensureWorker = () =>
    (worker ??= createWorker('eng', OEM.LSTM_ONLY, { langPath: LANG_PATH, gzip: true, cacheMethod: 'none', logger: () => {}, errorHandler: () => {} })
      .then(async (w) => {
        try {
          await w.setParameters(PAGE_PARAMS); // the page mode is ours from the first job on, not tesseract.js's default
          return w;
        } catch (e) {
          await w.terminate().catch(() => {});
          throw e;
        }
      })
      .catch((e) => {
        worker = null; // a failed load is retried by the next job
        throw e;
      }));
  const resetWorker = async () => {
    const w = worker;
    worker = null;
    await w?.then((x) => x.terminate()).catch(() => {});
  };
  // A timed-out job keeps running in the background until its next step; this stops it before it touches a worker.
  // Returns the text, lines and words (with boxes), so the reference can be re-read on its own (checkReference).
  const tesseract = async (canvas, job, params) => {
    if (job.aborted) throw new ReadError('timeout');
    const w = await ensureWorker();
    if (job.aborted) throw new ReadError('timeout');
    if (params) await w.setParameters(params);
    job.passes = (job.passes ?? 0) + 1; // reported as timingsMs.ocrPasses (a count, not a time)
    try {
      const { data } = await w.recognize(canvas.toBuffer('image/png'), {}, { text: true, blocks: true });
      const words = (data.blocks ?? []).flatMap((b) => b.paragraphs.flatMap((p) => p.lines.flatMap((l) => l.words)));
      return { engine: 'tesseract', text: data.text, lines: tessLines(data), words, canvas, confidence: data.confidence ?? 0 };
    } finally {
      if (params) await w.setParameters(PAGE_PARAMS);
    }
  };
  // PaddleOCR page: detection + recognition in the sidecar, one box per text line. Words are approximated by lines.
  const paddleRead = async (canvas, job) => {
    if (job.aborted) throw new ReadError('timeout');
    job.passes = (job.passes ?? 0) + 1;
    const r = await paddle.recognize(canvas.toBuffer('image/png'), Math.max(1000, job.deadline - Date.now()));
    const lines = r.lines.map((l) => ({ text: l.text, page: 1, box: { x0: l.box[0], y0: l.box[1], x1: l.box[2], y1: l.box[3] }, confidence: l.score }));
    const words = lines.map((l) => ({ text: l.text, bbox: l.box, confidence: l.confidence }));
    const confidence = lines.length ? (100 * lines.reduce((s, l) => s + l.confidence, 0)) / lines.length : 0;
    return { engine: 'paddleocr', text: lines.map((l) => l.text).join('\n'), lines, words, canvas, confidence };
  };
  const primary = engine === 'paddle' ? paddleRead : (c, job, params) => tesseract(c, job, params);

  /** A box cropped and scaled to a text height of `height` px, on white. */
  const crop = (page, box, height) => {
    const { x0, y0, x1, y1 } = box;
    const pad = Math.round((y1 - y0) * 0.4);
    const k = height / Math.max(1, y1 - y0);
    const w = x1 - x0 + 2 * pad;
    const h = y1 - y0 + 2 * pad;
    const { c, ctx } = whiteCanvas(w * k, h * k);
    ctx.drawImage(page.canvas, x0 - pad, y0 - pad, w, h, 0, 0, c.width, c.height);
    return c;
  };

  /**
   * MC-REC-003: OCR of the same reference changes with scale (measured on synthetic receipts: the scanned telebirr
   * PDF read TBSYN00042 at 2x but TBSYNO00042 at 3x/4x; a CBE reference read FT26SYNOOO1A at every scale, letter O
   * for digit 0; 007C stress set: "N5" read as "NS" or "NS5"). So an OCR-only reference (no QR, no PDF text layer) is
   * re-read from its own box and must read identically again; anything else flags it `uncertain` (manual entry).
   * Nothing is rewritten character by character, and matching stays exact, so a wrong reading can only send a claim to
   * manual review, never match another payment.
   *  - Tesseract reference: three Tesseract re-reads at text heights of about 24, 48 and 72 px must all agree.
   *  - PaddleOCR reference (007C WO-189): its line must score at least PADDLE_MIN_SCORE and a PaddleOCR re-read of the
   *    whole line at another scale must return the reference as a whole token. (A sub-box estimated from character
   *    counts clipped letters of proportional fonts: 9 of 20 stress references failed on our crop, not on OCR.
   *    Tesseract re-reads are not the veto either: they misread 17 of 20 references PaddleOCR had read correctly.)
   *  - O, I or L in the reference (letters OCR puts in place of 0 and 1) needs the second engine: on the tesseract
   *    engine it is always flagged; otherwise the other engine must read the identical string (PaddleOCR reference:
   *    at least two of the three Tesseract re-reads). Any disagreement keeps the flag.
   * shortcut: heights and PADDLE_MIN_SCORE were tuned on synthetic receipts only; retune on genuine samples (MC-REC-003).
   */
  async function checkReference(fields, page, job, diag) {
    if (!fields.reference || fields.conflict || fields.qrReference === fields.reference) return fields;
    const flag = (why) => {
      if (diag) diag.referenceCheck = why;
      return { ...fields, uncertain: true, reasons: [...new Set([...(fields.reasons ?? []), 'reference_uncertain'])] };
    };
    const word = page.words.find((w) => w.text.replace(/[^A-Za-z0-9]/g, '').toUpperCase().includes(fields.reference));
    if (!word) return flag('box_not_found');
    // A PaddleOCR line box may hold the label too: re-read only the reference's share of the line.
    let box = word.bbox;
    const t = word.text.toUpperCase();
    if (t.replace(/[^A-Z0-9]/g, '') !== fields.reference) {
      const at = t.lastIndexOf(fields.reference);
      const per = (box.x1 - box.x0) / Math.max(1, t.length);
      box = { ...box, x0: Math.round(box.x0 + per * Math.max(0, at - 0.5)), x1: Math.round(box.x0 + per * Math.min(t.length, at + fields.reference.length + 0.5)) };
    }
    const clean = (x) => x.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    const tessReads = async () => {
      const out = [];
      for (const height of [24, 48, 72]) out.push(clean((await tesseract(crop(page, box, height), job, WORD_PARAMS)).text));
      return out;
    };
    const ambiguous = /[OIL]/.test(fields.reference);
    if (page.engine === 'paddleocr') {
      if (diag) diag.referenceScore = word.confidence;
      if (!(word.confidence >= PADDLE_MIN_SCORE)) return flag('paddle_low_score');
      const tokens = (x) => x.toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);
      const again = tokens((await paddleRead(crop(page, word.bbox, 48), job)).text);
      if (diag) diag.rereads = [fields.reference, again.join(' ')];
      if (!again.includes(fields.reference)) return flag('rereads_disagree');
      if (!ambiguous) return fields;
      const other = [];
      // Single-line mode (7), not single-word (8): a whole line read as one word runs the reference into its neighbours.
      for (const height of [24, 48, 72]) other.push(tokens((await tesseract(crop(page, word.bbox, height), job, { ...WORD_PARAMS, tessedit_pageseg_mode: '7' })).text));
      if (diag) diag.secondEngineReads = other.map((r) => r.join(' '));
      return other.filter((r) => r.includes(fields.reference)).length >= 2 ? fields : flag('ambiguous_characters_engines_disagree');
    }
    const reads = [fields.reference, ...(await tessReads())];
    if (diag) diag.rereads = reads;
    if (!reads.every((r) => r === reads[0])) return flag('rereads_disagree');
    if (!ambiguous) return fields;
    if (engine === 'tesseract') return flag('ambiguous_characters');
    const other = clean((await paddleRead(crop(page, box, 48), job)).text);
    if (diag) diag.secondEngineRead = other;
    return other === fields.reference ? fields : flag('ambiguous_characters_engines_disagree');
  }

  /**
   * Hybrid (WO-198): Tesseract first, its reference checked. PaddleOCR reads the page only when that left something
   * PaddleOCR could fix: no reference (and no labelled reference in an unsupported format, which a better reading
   * cannot change), an uncertain reference, a conflict, or no amount. The PaddleOCR reading replaces Tesseract's only
   * if its own reference passes its own check, or if it has more fields where Tesseract had no reference. Never both
   * engines on every receipt (007C benchmark: whole-page PaddleOCR on 14 of 66 synthetic receipts; checkReference adds crop-only re-reads).
   */
  async function readCanvas(src, t, job, diag) {
    let t0 = Date.now();
    const qr = qrOf(src);
    t.qr = (t.qr ?? 0) + Date.now() - t0;
    t0 = Date.now();
    const dark = isDark(src);
    if (diag) diag.dark = dark;
    const c = invertDark && dark ? inverted(src) : src;
    let page = await primary(c, job);
    let fields = combine(readingOf(page), qr, diag);
    if (page.engine === 'tesseract' && !found(fields) && twoColumn(page)) {
      const r = await tesseract(c, job, ROW_PARAMS);
      ({ fields, page } = better({ fields, page }, { fields: combine(readingOf(r), qr), page: r }));
    }
    // Sideways or upside-down photo: retry rotated, best result wins (bounded by the job timeout). A confidently read
    // upright page whose fields are incomplete (unsupported wording, cropped reference) is not re-read: that never
    // helped. 007C: a page whose words run vertically is not upright, whatever its confidence.
    const upright = page.confidence >= MIN_UPRIGHT_CONFIDENCE && !sideways(page.words);
    let view = c; // the orientation the kept reading came from: the hybrid second engine reads the same one
    if (!upright) {
      for (const deg of [90, 270, 180]) {
        if (found(fields)) break;
        const turned = rotated(c, deg);
        const r = await primary(turned, job);
        const f = combine(readingOf(r), qr);
        if (fieldCount(f) > fieldCount(fields) || (f.reference && !fields.reference)) [fields, page, view] = [f, r, turned];
      }
    }
    if (diag) diag.text = page.text;
    fields = await checkReference(fields, page, job, diag);
    const reasons = fields.reasons ?? [];
    const paddleMayHelp = fields.uncertain || fields.conflict || !fields.amountMinor || (!fields.reference && !reasons.includes('reference_unsupported_format'));
    if (engine === 'hybrid' && paddleMayHelp && !job.aborted) {
      const r = await paddleRead(view, job);
      const second = diag ? {} : null;
      const f = await checkReference(combine(readingOf(r), qr), r, job, second);
      const take = (f.reference && !f.uncertain && !f.conflict) || (!fields.reference && fieldCount(f) > fieldCount(fields));
      if (take) [fields, page] = [f, r];
      if (diag) Object.assign(diag, { secondEngine: 'paddleocr', secondEngineUsed: take, secondEngineCheck: second?.referenceCheck ?? null, ...(take ? { text: r.text } : {}) });
    }
    t.ocr = (t.ocr ?? 0) + Date.now() - t0;
    return { fields: withProfile(job, fields, page.text), page };
  }

  async function readImage(bytes, type, t, job, diag) {
    const size = imageSize(bytes, type);
    if (!size) throw new ReadError('malformed');
    if (size.w > LIMITS.maxSidePx || size.h > LIMITS.maxSidePx || size.w * size.h > LIMITS.maxPixels) throw new ReadError('too_large');
    const t0 = Date.now();
    const img = await loadImage(bytes).catch(() => {
      throw new ReadError('malformed');
    });
    const longest = Math.max(img.width, img.height);
    const k = longest > LIMITS.workSidePx ? LIMITS.workSidePx / longest : longest < LIMITS.minSidePx ? Math.min(3, LIMITS.minSidePx / longest) : 1;
    const { c, ctx } = whiteCanvas(img.width * k, img.height * k);
    ctx.drawImage(img, 0, 0, c.width, c.height);
    t.decode = Date.now() - t0;
    return (await readCanvas(c, t, job, diag)).fields;
  }

  async function readPdf(bytes, t, job, diag, nativeOnly, telebirr = null) {
    let t0 = Date.now();
    const task = pdfjs.getDocument({
      data: new Uint8Array(bytes), // copy: pdf.js detaches its input
      isEvalSupported: false,
      enableXfa: false,
      disableFontFace: true,
      useSystemFonts: false,
      standardFontDataUrl: FONT_PATH,
      maxImageSize: 16_000_000,
      disableAutoFetch: true,
      stopAtErrors: false,
      verbosity: 0,
    });
    const render = async (page) => {
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: Math.min(3, LIMITS.workSidePx / Math.max(base.width, base.height)) });
      const { c, ctx } = whiteCanvas(viewport.width, viewport.height);
      await page.render({ canvasContext: ctx, canvas: c, viewport, annotationMode: pdfjs.AnnotationMode.DISABLE }).promise;
      return c;
    };
    try {
      const pdf = await task.promise;
      if (pdf.numPages > LIMITS.pdfMaxPages) throw new ReadError('unsupported');
      const pages = [];
      for (let p = 1; p <= Math.min(pdf.numPages, LIMITS.pdfReadPages); p++) pages.push(await pdf.getPage(p));
      const lines = [];
      for (const [i, page] of pages.entries()) {
        const { items } = await page.getTextContent();
        const text = items.map((it) => (it.str ?? '') + (it.hasEOL ? '\n' : ' ')).join('');
        for (const l of text.split('\n')) lines.push({ text: l, page: i + 1 });
      }
      t.pdfText = Date.now() - t0;
      const hasText = (lines.map((l) => l.text).join('').match(/[A-Za-z0-9]/g) ?? []).length >= 20;
      t0 = Date.now();
      // MC-037P: the telebirr PDF check after a Mistral reading: page 1's QR; the printed text (text layer, else local OCR of the
      // page) only when the QR does not already confirm Mistral's reference.
      if (telebirr) {
        const page1 = await render(pages[0]);
        const qr = telebirrQrReference(qrOf(page1));
        t.qr = Date.now() - t0;
        if (qr && qr === telebirr.confirm) return { qr };
        // The page's own reading pipeline (layout second pass, rotation): a first pass alone missed the genuine invoice row.
        const printed = tenCharTokens(hasText ? lines.map((l) => l.text).join('\n') : (await readCanvas(page1, t, job, null)).page.text);
        return { qr, printed };
      }
      // 007D: the managed-OCR route asks for the text layer only; a scanned PDF goes to managed OCR, not local OCR.
      if (!hasText && nativeOnly) throw new ReadError('no_text_layer');
      // Text layer: exact; page 1 is rendered only for its QR.
      if (hasText) {
        const qr = qrOf(await render(pages[0]));
        t.render = Date.now() - t0;
        if (diag) diag.text = lines.map((l) => l.text).join('\n');
        return withProfile(job, combine({ engine: 'pdf-text', lines }, qr, diag), lines.map((l) => l.text).join('\n'));
      }
      // Image-only (scanned) PDF: each page is read like a photo (same engine, layout, rotation and reference checks).
      // When no single page has both reference and amount, the pages are read together (fields split across pages).
      const read = [];
      for (const page of pages) {
        const r = await readCanvas(await render(page), t, job, diag);
        read.push(r);
        if (found(r.fields)) return r.fields;
      }
      t.render = Date.now() - t0;
      if (read.length > 1) {
        const all = read.flatMap((r, i) => r.page.lines.map((l) => ({ ...l, page: i + 1 })));
        // shortcut: the joined-pages reading gets no CBE profile facts (fromReaderResult then keeps only an FT reference); a CBE receipt is one page.
        const f = combine({ engine: read[0].page.engine, lines: all }, null);
        // A reference from the joined pages has not been re-read: it may only be used when one page already had it.
        if (f.reference && !read.some((r) => r.fields.reference === f.reference && !r.fields.uncertain)) {
          f.uncertain = true;
          f.reasons = [...new Set([...(f.reasons ?? []), 'reference_uncertain'])];
        }
        const best = read.reduce((a, b) => (fieldCount(b.fields) > fieldCount(a.fields) ? b : a)).fields;
        return fieldCount(f) > fieldCount(best) ? f : best;
      }
      return read[0]?.fields ?? {};
    } catch (e) {
      if (e instanceof ReadError) throw e;
      if (e?.name === 'PasswordException') throw new ReadError('encrypted');
      throw new ReadError('malformed');
    } finally {
      await task.destroy().catch(() => {});
    }
  }

  return {
    engine,
    /**
     * bytes -> { ok: true, fields, timingsMs } | { ok: false, error }. Never throws. `nativeOnly` (007D managed route):
     * a PDF's text layer or `no_text_layer` (an internal code the router handles; never sent to the Worker).
     */
    async read(input, { nativeOnly = false, profile = null, deadline = null, telebirrPdf = null } = {}) {
      const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
      const t = {};
      const started = Date.now();
      // MC-FINAL-RELEASE-012 (WO-06): never past the customer's absolute verification deadline (epoch ms), when given.
      const job = { aborted: false, deadline: Math.min(started + jobMs, Number.isFinite(deadline) ? deadline : Infinity), profile };
      const diag = diagnostics ? { engine } : null;
      try {
        if (bytes.length > LIMITS.maxBytes) throw new ReadError('too_large');
        const type = sniff(bytes);
        if (!type || (telebirrPdf && type !== 'pdf')) throw new ReadError('unsupported');
        const work = type === 'pdf' ? readPdf(bytes, t, job, diag, nativeOnly, telebirrPdf) : nativeOnly ? Promise.reject(new ReadError('no_text_layer')) : readImage(bytes, type, t, job, diag);
        work.catch(() => {}); // after a timeout nobody awaits it
        const fields = await withTimeout(work, Math.max(0, job.deadline - started));
        t.total = Date.now() - started;
        if (telebirrPdf) return { ok: true, telebirrPdf: fields, timingsMs: t }; // { qr, printed? }: evidence for the router, never fields
        t.ocrPasses = job.passes ?? 0;
        const res = fieldCount(fields) ? { ok: true, fields, timingsMs: t } : { ok: false, error: 'unreadable' };
        return diag ? { ...res, diagnostic: diag } : res;
      } catch (e) {
        if (e instanceof ReadError && e.code === 'timeout') {
          job.aborted = true;
          await resetWorker(); // possibly mid-recognize: replace it
          await paddle?.restart();
        }
        const res = { ok: false, error: e instanceof ReadError ? e.code : 'internal' };
        return diag ? { ...res, diagnostic: { ...diag, exception: String(e?.message ?? e).slice(0, 200) } } : res;
      }
    },
    async close() {
      await resetWorker();
      await paddle?.close();
    },
  };
}
