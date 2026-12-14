// Receipt reader for native Telegram attachments (WO-071..075). Runs on the processor machine only, in memory:
// bytes in, permitted payment fields out. Nothing is written to disk (tesseract cacheMethod 'none', no temp files)
// and no network calls are made (the English model is loaded from the local @tesseract.js-data package).
// QR content is untrusted text: never opened, fetched or navigated to; it only feeds the extractor.
// Results are suggestions for the customer to confirm; they never authorize a payment.
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import jsQR from 'jsqr';
import { createWorker, OEM } from 'tesseract.js';
import { LIMITS } from './limits.mjs';
import { imageSize, sniff } from './sniff.mjs';

export { imageSize, sniff };

const require = createRequire(import.meta.url);
const { extractReceiptDetails } = await import(pathToFileURL(require.resolve('@mc/domain')).href);
const pdfjs = await import(pathToFileURL(join(dirname(require.resolve('pdfjs-dist/package.json')), 'legacy/build/pdf.mjs')).href);
const LANG_PATH = join(dirname(require.resolve('@tesseract.js-data/eng/package.json')), '4.0.0_best_int');
const FONT_PATH = join(dirname(require.resolve('pdfjs-dist/package.json')), 'standard_fonts') + '/';

export { LIMITS };

export class ReadError extends Error {
  constructor(code) {
    super(code);
    this.code = code; // matches the Worker's receiptResult error enum
  }
}

const RESULT_PATTERNS = {
  provider: /^(cbe|telebirr)$/,
  reference: /^[A-Z0-9]{6,32}$/,
  payerSuffix: /^\d{4}$/,
  receiverSuffix: /^\d{4}$/,
  status: /^[a-z]{3,12}$/,
  occurredAt: /^[\w ,:/.-]{6,40}$/,
  qrReference: /^[A-Z0-9]{6,32}$/,
};

/** Only the permitted fields, in the shapes the Worker accepts; anything else (names, balances, raw text) is dropped. */
export function permittedFields(d) {
  const out = {};
  for (const [k, re] of Object.entries(RESULT_PATTERNS)) if (typeof d[k] === 'string' && re.test(d[k])) out[k] = d[k];
  if (Number.isSafeInteger(d.amountMinor) && d.amountMinor > 0 && d.amountMinor <= 100_000_000) out.amountMinor = d.amountMinor;
  if (d.conflict) out.conflict = true;
  if (d.uncertain) out.uncertain = true;
  return out;
}

// OCR misreads 0/O and 1/I/L; those alone are not a real disagreement with the (exact) QR reference.
const confusable = (ref) => ref.replace(/O/g, '0').replace(/[IL]/g, '1');

/** OCR text + optional QR text -> fields. When OCR and QR name different references, the customer must correct it. */
export function combine(text, qr) {
  const fromText = extractReceiptDetails(text ?? '');
  const fromQr = qr ? extractReceiptDetails(String(qr).slice(0, 2000)) : {};
  const fields = { ...fromText };
  if (fromQr.reference) {
    fields.qrReference = fromQr.reference;
    if (fromText.reference && confusable(fromText.reference) !== confusable(fromQr.reference)) fields.conflict = true;
    else fields.reference = fromQr.reference; // exact where OCR may be noisy
  }
  fields.provider ??= fromQr.provider;
  // 006B (WO-124): never pick silently between conflicting values. Two different CBE FT references on one receipt,
  // or a QR naming another provider than the text, send the customer to correct it.
  // shortcut: only FT references are counted; extend to labelled telebirr references if genuine samples show two.
  if (new Set(((text ?? '').match(/\bFT(?=[A-Z0-9]{0,9}\d)[A-Z0-9]{10}(?![A-Z])/g) ?? []).map(confusable)).size > 1) fields.conflict = true;
  if (fromQr.provider && fromText.provider && fromQr.provider !== fromText.provider) fields.conflict = true;
  return permittedFields(fields);
}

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

const found = (f) => !!(f.reference && f.amountMinor);
// Tesseract page segmentation: 3 = automatic page layout (default), 8 = one word. Whitelist only for the word pass.
const PAGE_PARAMS = { tessedit_pageseg_mode: '3', tessedit_char_whitelist: '' };
const WORD_PARAMS = { tessedit_pageseg_mode: '8', tessedit_char_whitelist: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789' };
// MC-REC-006: automatic layout (3) reads a two-column label/value screen as all labels, then all values. Single-column
// mode (4) keeps each row together. It runs only when rows rebuilt from the first pass show the layout needs it.
const ROW_PARAMS = { tessedit_pageseg_mode: '4' };
/** The reading with more fields; the first one on a tie. */
const better = (a, b) => (Object.keys(b.fields).length > Object.keys(a.fields).length ? b : a);
// AUD-05: retry rotated copies only when the upright reading is itself poor. Measured (MC-AUDIT-001, synthetic and
// fictional screens): upright first passes scored 80 or more, pages read the wrong way round 47 or less.
// shortcut: threshold tuned on synthetic screens only; re-check on genuine receipts (MC-REC-003).
const MIN_UPRIGHT_CONFIDENCE = 60;

/**
 * AUD-05: rows rebuilt from the first pass's word boxes (words whose vertical centres lie within half a text height
 * share a row, left to right). Used as a cheap layout test: if the rebuilt rows yield more fields than the page text,
 * the screen is two-column and is read again in single-column mode. The rebuilt text itself is not used for fields:
 * on the scanned R04 fixture it carried a first-pass digit misread (payer 6678 for 5678) that the single-column pass
 * reads correctly (MC-INTEGRATION-007A acceptance run).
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
/** True when the first pass, rebuilt into rows, yields more fields than its own text: a two-column layout. */
const needsRowPass = (page, fields, qr) => Object.keys(combine(rowsFromWords(page.words), qr)).length > Object.keys(fields).length;

/**
 * One reader per processor: a single reused tesseract worker (loading it costs ~0.4 s and ~80 MB).
 * read() is not re-entrant; the server processes one job at a time.
 */
export async function createReader({ jobMs = LIMITS.jobMs } = {}) {
  // The worker is held as a promise so a reset during loading also terminates the late-arriving worker.
  let worker = null;
  const ensureWorker = () =>
    (worker ??= createWorker('eng', OEM.LSTM_ONLY, { langPath: LANG_PATH, gzip: true, cacheMethod: 'none', logger: () => {}, errorHandler: () => {} }).catch((e) => {
      worker = null; // a failed load is retried by the next job
      throw e;
    }));
  const resetWorker = async () => {
    const w = worker;
    worker = null;
    await w?.then((x) => x.terminate()).catch(() => {});
  };
  // A timed-out job keeps running in the background until its next step; this stops it before it touches a worker.
  // Returns the text and the words (with boxes), so the reference can be re-read on its own (checkReference).
  const ocr = async (canvas, job, params) => {
    if (job.aborted) throw new ReadError('timeout');
    const w = await ensureWorker();
    if (job.aborted) throw new ReadError('timeout');
    if (params) await w.setParameters(params);
    job.passes = (job.passes ?? 0) + 1; // reported as timingsMs.ocrPasses (a count, not a time)
    try {
      const { data } = await w.recognize(canvas.toBuffer('image/png'), {}, { text: true, blocks: true });
      const words = (data.blocks ?? []).flatMap((b) => b.paragraphs.flatMap((p) => p.lines.flatMap((l) => l.words)));
      return { text: data.text, words, canvas, confidence: data.confidence ?? 0 };
    } finally {
      if (params) await w.setParameters(PAGE_PARAMS);
    }
  };

  /**
   * MC-REC-003: OCR of the same reference changes with scale (measured on synthetic receipts: the scanned telebirr
   * PDF read TBSYN00042 at 2x but TBSYNO00042 at 3x/4x; a CBE reference read FT26SYNOOO1A at every scale, letter O
   * for digit 0). So an OCR-only reference (no QR, no PDF text layer) is re-read from its own word box three times, at
   * text heights of about 24, 48 and 72 px, as one word limited to A-Z/0-9. The first reading is always the one shown
   * (a majority vote was tried and made a correct first reading wrong: crops are not more reliable). It is flagged `uncertain` when the readings disagree or when it contains O, I or L (letters OCR puts in place of
   * 0 and 1): the customer is then asked to compare it with the receipt. Nothing is rewritten character by character,
   * and matching stays exact, so a wrong reading can only send a claim to manual review, never match another payment.
   * shortcut: re-read heights were tuned on synthetic receipts only; retune on genuine samples (MC-REC-003).
   */
  async function checkReference(fields, page, job) {
    if (!fields.reference || fields.conflict || fields.qrReference === fields.reference) return fields;
    const word = page.words.find((w) => w.text.replace(/[^A-Za-z0-9]/g, '').toUpperCase() === fields.reference);
    if (!word) return { ...fields, uncertain: true };
    const { x0, y0, x1, y1 } = word.bbox;
    const pad = Math.round((y1 - y0) * 0.4);
    const reads = [fields.reference];
    for (const height of [24, 48, 72]) {
      const k = height / Math.max(1, y1 - y0);
      const w = x1 - x0 + 2 * pad;
      const h = y1 - y0 + 2 * pad;
      const { c, ctx } = whiteCanvas(w * k, h * k);
      ctx.drawImage(page.canvas, x0 - pad, y0 - pad, w, h, 0, 0, c.width, c.height);
      const r = await ocr(c, job, WORD_PARAMS);
      reads.push(r.text.replace(/[^A-Za-z0-9]/g, '').toUpperCase());
    }
    const agreed = reads.every((r) => r === reads[0]);
    return agreed && !/[OIL]/.test(fields.reference) ? fields : { ...fields, uncertain: true };
  }

  async function readImage(bytes, type, t, job) {
    const size = imageSize(bytes, type);
    if (!size) throw new ReadError('malformed');
    if (size.w > LIMITS.maxSidePx || size.h > LIMITS.maxSidePx || size.w * size.h > LIMITS.maxPixels) throw new ReadError('too_large');
    let t0 = Date.now();
    const img = await loadImage(bytes).catch(() => {
      throw new ReadError('malformed');
    });
    const longest = Math.max(img.width, img.height);
    const k = longest > LIMITS.workSidePx ? LIMITS.workSidePx / longest : longest < LIMITS.minSidePx ? Math.min(3, LIMITS.minSidePx / longest) : 1;
    const { c, ctx } = whiteCanvas(img.width * k, img.height * k);
    ctx.drawImage(img, 0, 0, c.width, c.height);
    t.decode = Date.now() - t0;
    t0 = Date.now();
    const qr = qrOf(c);
    t.qr = Date.now() - t0;
    t0 = Date.now();
    let page = await ocr(c, job);
    const upright = page.confidence >= MIN_UPRIGHT_CONFIDENCE;
    let fields = combine(page.text, qr);
    if (!found(fields) && needsRowPass(page, fields, qr)) {
      const r = await ocr(c, job, ROW_PARAMS);
      ({ fields, page } = better({ fields, page }, { fields: combine(r.text, qr), page: r }));
    }
    // Sideways or upside-down photo: retry rotated, best result wins (bounded by the job timeout). A confidently read
    // upright page whose fields are incomplete (unsupported wording, cropped reference) is not re-read: that never helped.
    for (const deg of [90, 270, 180]) {
      if (found(fields) || upright) break;
      const r = await ocr(rotated(c, deg), job);
      const f = combine(r.text, qr);
      if (Object.keys(f).length > Object.keys(fields).length) [fields, page] = [f, r];
    }
    fields = await checkReference(fields, page, job);
    t.ocr = Date.now() - t0;
    return fields;
  }

  async function readPdf(bytes, t, job) {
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
    try {
      const pdf = await task.promise;
      if (pdf.numPages > LIMITS.pdfMaxPages) throw new ReadError('unsupported');
      const pages = [];
      for (let p = 1; p <= Math.min(pdf.numPages, LIMITS.pdfReadPages); p++) pages.push(await pdf.getPage(p));
      let text = '';
      for (const page of pages) {
        const { items } = await page.getTextContent();
        text += items.map((i) => (i.str ?? '') + (i.hasEOL ? '\n' : ' ')).join('') + '\n';
      }
      t.pdfText = Date.now() - t0;
      const hasText = (text.match(/[A-Za-z0-9]/g) ?? []).length >= 20;
      let qr = null;
      let ocrText = '';
      const ocrPages = [];
      t0 = Date.now();
      // Text layer: render page 1 only, for its QR. Image-only (scanned) PDF: render and OCR each page.
      for (const page of hasText ? pages.slice(0, 1) : pages) {
        const base = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: Math.min(3, LIMITS.workSidePx / Math.max(base.width, base.height)) });
        const { c, ctx } = whiteCanvas(viewport.width, viewport.height);
        await page.render({ canvasContext: ctx, canvas: c, viewport, annotationMode: pdfjs.AnnotationMode.DISABLE }).promise;
        qr ??= qrOf(c);
        if (!hasText) {
          const r = await ocr(c, job);
          ocrPages.push(r);
          ocrText += r.text + '\n';
        }
      }
      t.render = Date.now() - t0;
      let fields = combine(hasText ? text : ocrText, qr);
      if (!hasText && !found(fields) && ocrPages.some((pg) => needsRowPass(pg, fields, qr))) {
        const rows = [];
        for (const pg of ocrPages) rows.push(await ocr(pg.canvas, job, ROW_PARAMS));
        const r = better({ fields, pages: ocrPages }, { fields: combine(rows.map((x) => x.text).join('\n'), qr), pages: rows });
        fields = r.fields;
        ocrPages.splice(0, ocrPages.length, ...r.pages);
      }
      // Scanned PDF: re-check an OCR-only reference on the page it was read from. A text layer is exact.
      const page = ocrPages.find((pg) => pg.words.some((w) => w.text.replace(/[^A-Za-z0-9]/g, '').toUpperCase() === fields.reference)) ?? ocrPages[0];
      if (page) fields = await checkReference(fields, page, job);
      return fields;
    } catch (e) {
      if (e instanceof ReadError) throw e;
      if (e?.name === 'PasswordException') throw new ReadError('encrypted');
      throw new ReadError('malformed');
    } finally {
      await task.destroy().catch(() => {});
    }
  }

  return {
    /** bytes -> { ok: true, fields, timingsMs } | { ok: false, error }. Never throws. */
    async read(input) {
      const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
      const t = {};
      const job = { aborted: false };
      const started = Date.now();
      try {
        if (bytes.length > LIMITS.maxBytes) throw new ReadError('too_large');
        const type = sniff(bytes);
        if (!type) throw new ReadError('unsupported');
        const work = type === 'pdf' ? readPdf(bytes, t, job) : readImage(bytes, type, t, job);
        work.catch(() => {}); // after a timeout nobody awaits it
        const fields = await withTimeout(work, jobMs);
        t.total = Date.now() - started;
        t.ocrPasses = job.passes ?? 0;
        return Object.keys(fields).length ? { ok: true, fields, timingsMs: t } : { ok: false, error: 'unreadable' };
      } catch (e) {
        if (e instanceof ReadError && e.code === 'timeout') {
          job.aborted = true;
          await resetWorker(); // possibly mid-recognize: replace it
        }
        return { ok: false, error: e instanceof ReadError ? e.code : 'internal' };
      }
    },
    close: resetWorker,
  };
}
