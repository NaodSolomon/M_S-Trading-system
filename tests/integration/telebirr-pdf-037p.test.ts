// MC-037P: the telebirr PDF check in the REAL local reader (pdf.js render, jsQR, Tesseract) on a FICTIONAL image-only PDF whose QR
// uses the genuine record layout; then the router with Mistral mocked. No network, no key, no genuine document.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createReader } from '../../services/receipt-processor/reader.mjs';
import { imagePdf, receiptImage } from '../../services/receipt-processor/fixtures.mjs';
// @ts-expect-error untyped .mjs
import { createRoutedReader, noLocalEngine } from '../../services/receipt-processor/routed.mjs';
import { tbQr } from '../fixtures/pdf-037.ts';

const REF = 'QAG3O3IIK1';
let reader: Awaited<ReturnType<typeof createReader>>;
let pdf: Uint8Array;
beforeAll(async () => {
  reader = await createReader();
  const lines = ['telebirr Transaction information', 'Credited party account no 2519****8269', `Invoice No.   ${REF}`, 'Settled Amount   3,000 Birr', 'Total Paid Amount   3,006 Birr'];
  pdf = imagePdf(await receiptImage({ provider: 'telebirr', format: 'jpeg', qr: tbQr(REF), lines }));
});
afterAll(() => reader.close());

describe('037P: telebirr PDF check in the local reader', () => {
  it('QR equal to the reference to confirm: QR only, no OCR', async () => {
    const r = await reader.read(pdf, { telebirrPdf: { confirm: REF } });
    expect(r).toMatchObject({ ok: true, telebirrPdf: { qr: REF } });
    expect(r.ok && r.telebirrPdf.printed).toBeUndefined();
  }, 30_000);

  it('a different reference to confirm: the QR value plus the printed 10-character tokens', async () => {
    const r = await reader.read(pdf, { telebirrPdf: { confirm: 'QAG3O3HK1' } });
    expect(r.ok && r.telebirrPdf.qr).toBe(REF);
    const glyphs = (s: string) => s.replace(/O/g, '0').replace(/[IL]/g, '1');
    expect(r.ok && r.telebirrPdf.printed!.some((t) => glyphs(t) === glyphs(REF))).toBe(true); // O/0 and I/1 may differ; nothing else
  }, 60_000);

  it('end to end: the 037O-shaped misreading from Mistral is replaced by the QR value the printed number corroborates', async () => {
    const managed = { read: async () => ({ ok: true, fields: { provider: 'telebirr', reference: 'QAG3O3HK1', amountMinor: 300000, currency: 'ETB' }, notes: [], attempts: 1, ms: 0 }), health: () => ({}), cacheTag: 't' };
    const r = createRoutedReader({ local: noLocalEngine(), managed, fallback: 'none', mode: 'mistral', verifier: reader });
    const out = await r.read(pdf);
    expect([out.fields.reference, out.diagnostics.workerAction, out.diagnostics.telebirrPdf.outcome]).toEqual([REF, 'submit_reference', 'telebirr_pdf_qr_over_mistral_printed_agrees']);
  }, 60_000);

  it('a screenshot is never given the PDF check', async () => {
    const png = await receiptImage({ provider: 'telebirr', qr: tbQr(REF) });
    expect(await reader.read(png, { telebirrPdf: { confirm: REF } })).toEqual({ ok: false, error: 'unsupported' });
  }, 30_000);
});
