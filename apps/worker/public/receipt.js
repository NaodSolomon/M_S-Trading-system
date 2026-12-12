/* global window, document, createImageBitmap, BarcodeDetector, setTimeout, clearTimeout */
// On-device receipt reading (WO-033/034/035), imported lazily by the enrollment page when a file is picked.
// Images and PDFs never leave the browser: OCR (tesseract.js), PDF (pdf.js) and QR (BarcodeDetector, jsQR)
// all run locally from self-hosted files in ./dist/. Results are suggestions the customer must confirm.
// QR content is untrusted text: it is never opened, fetched or navigated to; it only feeds the extractor.
import { extractReceiptHints } from './dist/receipt-extract.mjs';

const MB = 1024 * 1024;
const MAX_IMAGE_BYTES = 8 * MB;
const MAX_PDF_BYTES = 5 * MB;
const MAX_PDF_PAGES = 3;
const MAX_SIDE_PX = 2400; // longest side handed to OCR/QR; larger images are downscaled
const PDF_OPEN_MS = 20_000;
const OCR_MS = 180_000; // includes the one-time ~6 MB model download on a slow connection
const V = new URL('./dist/', import.meta.url).href;

class ReceiptError extends Error {
  name = 'ReceiptError';
}

/** File type from magic bytes; the browser-reported MIME type is only cross-checked. */
function sniff(head) {
  const b = new Uint8Array(head);
  const ascii = (o, n) => String.fromCharCode(...b.slice(o, o + n));
  if (b[0] === 0x89 && ascii(1, 3) === 'PNG') return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') return 'image/webp';
  if (ascii(0, 5) === '%PDF-') return 'application/pdf';
  return null;
}

function withTimeout(promise, ms, message) {
  let timer;
  const timeout = new Promise((_, reject) => (timer = setTimeout(() => reject(new ReceiptError(message)), ms)));
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function scaledCanvas(source, width, height) {
  const k = Math.min(1, MAX_SIDE_PX / Math.max(width, height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(width * k));
  c.height = Math.max(1, Math.round(height * k));
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff'; // transparent PNG screenshots OCR badly on black
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(source, 0, 0, c.width, c.height);
  return c;
}

let jsQrLoaded;
function loadJsQr() {
  jsQrLoaded ??= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = V + 'jsqr/jsQR.js';
    s.onload = resolve;
    s.onerror = () => reject(new ReceiptError('The QR reader could not be loaded.'));
    document.head.appendChild(s);
  });
  return jsQrLoaded;
}

async function decodeQr(canvas) {
  if ('BarcodeDetector' in window) {
    try {
      const codes = await new BarcodeDetector({ formats: ['qr_code'] }).detect(canvas);
      if (codes.length) return codes[0].rawValue;
    } catch {
      // unsupported format list or detector failure: fall back to jsQR
    }
  }
  try {
    await loadJsQr();
    const img = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
    return window.jsQR(img.data, img.width, img.height, { inversionAttempts: 'attemptBoth' })?.data || null;
  } catch {
    return null; // QR is optional; OCR text still helps
  }
}

async function ocr(canvas, say) {
  const { default: Tesseract } = await import(V + 'tesseract/tesseract.esm.min.js');
  let worker;
  let finished = false;
  const run = (async () => {
    const w = await Tesseract.createWorker('eng', 1 /* LSTM only */, {
      workerPath: V + 'tesseract/worker.min.js',
      corePath: V + 'tesseract/',
      langPath: V + 'tesseract/lang',
      workerBlobURL: false, // a same-origin worker URL keeps the CSP free of blob:
      logger: (m) => say(m.status === 'recognizing text' ? `Reading text… ${Math.round(m.progress * 100)}%` : 'Preparing the text reader (first time can take a minute)…'),
    });
    if (finished) return void w.terminate(); // timed out while loading
    worker = w;
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    return (await w.recognize(blob)).data.text;
  })();
  try {
    return await withTimeout(run, OCR_MS, 'Reading the receipt took too long.');
  } finally {
    finished = true;
    worker?.terminate();
  }
}

async function readImage(file, say) {
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new ReceiptError('This image could not be opened.');
  });
  try {
    const canvas = scaledCanvas(bitmap, bitmap.width, bitmap.height);
    say('Looking for a QR code…');
    const qr = await decodeQr(canvas);
    return { qr, text: await ocr(canvas, say) };
  } finally {
    bitmap.close();
  }
}

async function readPdf(bytes, say) {
  say('Opening the PDF…');
  const pdfjs = await import(V + 'pdfjs/pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = V + 'pdfjs/pdf.worker.min.mjs';
  // `data` is transferred to the PDF worker (detached here) and dropped with it in destroy().
  const task = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    isEvalSupported: false, // no eval path exists in pdf.js 6; kept explicit
    enableXfa: false,
    disableFontFace: true,
    useSystemFonts: false,
    maxImageSize: 16_000_000,
    wasmUrl: V + 'pdfjs/wasm/',
    disableAutoFetch: true,
  });
  try {
    const pdf = await withTimeout(task.promise, PDF_OPEN_MS, 'Opening the PDF took too long.');
    const pages = [];
    for (let p = 1; p <= Math.min(pdf.numPages, MAX_PDF_PAGES); p++) pages.push(await pdf.getPage(p));
    let text = '';
    for (const page of pages) {
      const { items } = await page.getTextContent();
      text += items.map((i) => (i.str ?? '') + (i.hasEOL ? '\n' : ' ')).join('') + '\n';
    }
    const hasText = (text.match(/[A-Za-z0-9]/g) ?? []).length >= 20;
    let qr = null;
    let ocrText = '';
    // Text layer present: render page 1 only, for its QR code. Image-only PDF: render and OCR each page.
    for (const page of hasText ? pages.slice(0, 1) : pages) {
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: Math.min(3, MAX_SIDE_PX / Math.max(base.width, base.height)) });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const canvasContext = canvas.getContext('2d', { willReadFrequently: true });
      await page.render({ canvasContext, viewport, annotationMode: pdfjs.AnnotationMode.DISABLE }).promise;
      qr ??= await decodeQr(canvas);
      if (!hasText) ocrText += (await ocr(canvas, say)) + '\n';
    }
    return { qr, text: hasText ? text : ocrText };
  } catch (e) {
    if (e instanceof ReceiptError) throw e;
    if (e?.name === 'PasswordException') throw new ReceiptError('This PDF is password-protected.');
    throw new ReceiptError('This PDF could not be read.');
  } finally {
    await task.destroy();
  }
}

/**
 * Reads a receipt image or PDF on this device and returns form suggestions plus any QR text (plain text).
 * Throws ReceiptError with a customer-readable message; the caller falls back to manual entry.
 */
export async function readReceipt(file, say) {
  const kind = sniff(await file.slice(0, 12).arrayBuffer());
  if (!kind || (file.type && file.type !== kind)) throw new ReceiptError('Use a PNG, JPEG or WebP image, or a PDF.');
  const pdf = kind === 'application/pdf';
  if (file.size > (pdf ? MAX_PDF_BYTES : MAX_IMAGE_BYTES)) throw new ReceiptError(pdf ? 'Use a PDF under 5 MB.' : 'Use an image under 8 MB.');
  const r = pdf ? await readPdf(await file.arrayBuffer(), say) : await readImage(file, say);
  const qr = r.qr ? String(r.qr).slice(0, 2000) : null;
  // QR first: its FT reference is exact where OCR may be noisy. Only the first 20k chars are read.
  return { hints: extractReceiptHints(`${qr ?? ''}\n${r.text}`), qr };
}
