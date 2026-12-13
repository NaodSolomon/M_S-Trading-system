// Receipt reader limits, in their own module so the processor's parent process can use them without loading the
// OCR and PDF libraries (those run in the reader child process, see isolated.mjs).
export const LIMITS = {
  maxBytes: 10 * 1024 * 1024,
  maxSidePx: 10_000, // header check, before any decode
  maxPixels: 25_000_000, // WO-087: a 40 MP image peaked the reader at 645 MB; 25 MP at about 360 MB (1 GB host)
  workSidePx: 2400, // longest side handed to OCR/QR
  minSidePx: 1200, // small (Telegram-compressed) photos are upscaled to this for OCR
  pdfMaxPages: 10, // more pages: refused as unsupported
  pdfReadPages: 3,
  jobMs: 60_000, // whole job; OCR cannot be interrupted, so the worker is replaced on timeout
};
