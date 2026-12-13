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
import { imageSize, sniff } from './sniff.mjs';

export { imageSize, sniff };

const require = createRequire(import.meta.url);
const { extractReceiptDetails } = await import(pathToFileURL(require.resolve('@mc/domain')).href);
const pdfjs = await import(pathToFileURL(join(dirname(require.resolve('pdfjs-dist/package.json')), 'legacy/build/pdf.mjs')).href);
const LANG_PATH = join(dirname(require.resolve('@tesseract.js-data/eng/package.json')), '4.0.0_best_int');
const FONT_PATH = join(dirname(require.resolve('pdfjs-dist/package.json')), 'standard_fonts') + '/';

export const LIMITS = {
  maxBytes: 10 * 1024 * 1024,
  maxSidePx: 10_000, // header check, before any decode
  maxPixels: 40_000_000,
  workSidePx: 2400, // longest side handed to OCR/QR
  minSidePx: 1200, // small (Telegram-compressed) photos are upscaled to this for OCR
  pdfMaxPages: 10, // more pages: refused as unsupported
  pdfReadPages: 3,
  jobMs: 60_000, // whole job; OCR cannot be interrupted, so the worker is replaced on timeout
};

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
  const ocr = async (canvas, job) => {
    if (job.aborted) throw new ReadError('timeout');
    const w = await ensureWorker();
    if (job.aborted) throw new ReadError('timeout');
    return (await w.recognize(canvas.toBuffer('image/png'))).data.text;
  };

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
    let fields = combine(await ocr(c, job), qr);
    // Sideways or upside-down photo: retry rotated, best result wins (bounded by the job timeout).
    for (const deg of [90, 270, 180]) {
      if (found(fields)) break;
      const f = combine(await ocr(rotated(c, deg), job), qr);
      if (Object.keys(f).length > Object.keys(fields).length) fields = f;
    }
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
      t0 = Date.now();
      // Text layer: render page 1 only, for its QR. Image-only (scanned) PDF: render and OCR each page.
      for (const page of hasText ? pages.slice(0, 1) : pages) {
        const base = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: Math.min(3, LIMITS.workSidePx / Math.max(base.width, base.height)) });
        const { c, ctx } = whiteCanvas(viewport.width, viewport.height);
        await page.render({ canvasContext: ctx, canvas: c, viewport, annotationMode: pdfjs.AnnotationMode.DISABLE }).promise;
        qr ??= qrOf(c);
        if (!hasText) ocrText += (await ocr(c, job)) + '\n';
      }
      t.render = Date.now() - t0;
      return combine(hasText ? text : ocrText, qr);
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
