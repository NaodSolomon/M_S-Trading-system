// WO-073/074/075/077: the processor's reader on generated SYNTHETIC receipts (no real receipts exist in the repo).
// These prove the pipeline works; they say nothing about accuracy on genuine CBE/telebirr layouts.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createReader, combine, permittedFields, LIMITS } from '../../services/receipt-processor/reader.mjs';
import { receiptImage, receiptPdf, SYNTHETIC } from '../../services/receipt-processor/fixtures.mjs';

let reader: Awaited<ReturnType<typeof createReader>>;
beforeAll(async () => void (reader = await createReader()));
afterAll(() => reader.close());

const fieldsOf = async (bytes: Uint8Array) => {
  const r = await reader.read(bytes);
  if (!r.ok) throw new Error(`read failed: ${r.error}`);
  return r.fields;
};

describe('receipt reader (synthetic fixtures)', () => {
  it('screenshot OCR: principal amount, not total debited / fees; QR reference used; PNG, JPEG, WebP', async () => {
    for (const format of ['png', 'jpeg', 'webp'] as const) {
      const f = await fieldsOf(await receiptImage({ provider: 'cbe', format }));
      expect(f).toMatchObject({ provider: 'cbe', reference: SYNTHETIC.cbe.reference, qrReference: SYNTHETIC.cbe.reference, amountMinor: 300000, payerSuffix: '1234', status: 'completed' });
      expect(f.conflict).toBeUndefined();
      expect(f.uncertain).toBeUndefined(); // QR-confirmed reference: exact
    }
    const t = await fieldsOf(await receiptImage({ provider: 'telebirr', format: 'jpeg' }));
    expect(t).toMatchObject({ provider: 'telebirr', reference: 'TBSYN00042', amountMinor: 330000 });
  }, 60_000);

  it('Telegram-compressed (small) and rotated photos are still read', async () => {
    expect(await fieldsOf(await receiptImage({ provider: 'telebirr', format: 'jpeg', scale: 0.45 }))).toMatchObject({ reference: 'TBSYN00042', amountMinor: 330000 });
    expect(await fieldsOf(await receiptImage({ provider: 'cbe', rotate: 90 }))).toMatchObject({ reference: SYNTHETIC.cbe.reference, amountMinor: 300000 });
  }, 60_000);

  it('OCR and QR disagreeing on the reference is flagged as a conflict (customer must correct)', async () => {
    const f = await fieldsOf(await receiptImage({ provider: 'cbe', qr: 'FT26OTHER999' }));
    expect(f.conflict).toBe(true);
    expect(f.qrReference).toBe('FT26OTHER999');
    // O/0 and I/1 OCR confusions alone are not a conflict; the exact QR value wins.
    expect(combine('Reference No: FT26SYNOOO1A\nAmount: 3,000.00 ETB', 'FT26SYN0001A')).toMatchObject({ reference: 'FT26SYN0001A' });
    // 006B: two different FT references in the text, or a QR naming another provider, are conflicts too.
    expect(combine('Provider: CBE\nReference No: FT26SYN3001A\nRelated reference: FT26SYN3002B\nAmount: 3,000.00 ETB', null).conflict).toBe(true);
    expect(combine('Reference No: FT26SYN0001A\nCopy: FT26SYNOOO1A\nAmount: 3,000.00 ETB', null).conflict).toBeUndefined(); // OCR variant of the same
    expect(combine('Provider: CBE\nReference No: FT26SYN4001Q\nAmount: 3,000.00 ETB', 'telebirr TBSYN4001Q').conflict).toBe(true);
  }, 30_000);

  it('a receipt without a reference or amount gives partial fields (customer fills the rest)', async () => {
    const f = await fieldsOf(await receiptImage({ provider: 'cbe', qr: null, lines: ['SYNTHETIC TEST FIXTURE', 'Commercial Bank of Ethiopia', 'Status: Completed'] }));
    expect(f.reference).toBeUndefined();
    expect(f.amountMinor).toBeUndefined();
  }, 30_000);

  it('PDF: text layer read directly, QR decoded from the rendered page; scanned PDF goes through OCR', async () => {
    const r = await reader.read(await receiptPdf({ provider: 'cbe' }));
    expect(r).toMatchObject({ ok: true, fields: { provider: 'cbe', reference: SYNTHETIC.cbe.reference, qrReference: SYNTHETIC.cbe.reference, amountMinor: 300000 } });
    expect(r.ok && r.timingsMs.pdfText).toBeGreaterThanOrEqual(0);
    const s = await fieldsOf(await receiptPdf({ provider: 'telebirr', mode: 'scanned' }));
    expect(s).toMatchObject({ provider: 'telebirr', amountMinor: 330000 });
    expect(s.reference).toMatch(/^TBSYN/); // OCR may misread a character here: the customer confirms or corrects it
  }, 60_000);

  it('MC-REC-003: an OCR-only reference that may be misread is flagged, never silently shown or rewritten', async () => {
    // Measured: these synthetic telebirr receipts read TBSYNO00042 (extra letter O) at some scales.
    for (const bytes of [await receiptPdf({ provider: 'telebirr', mode: 'scanned' }), await receiptImage({ provider: 'telebirr', format: 'jpeg' })]) {
      const f = await fieldsOf(bytes);
      expect(f.reference).toMatch(/^TBSYN/);
      if (f.reference !== SYNTHETIC.telebirr.reference) expect(f.uncertain).toBe(true);
    }
    // Letters OCR puts in place of digits (O, I, L) always flag an OCR-only reference; the value is left as read.
    const cbeNoQr = await fieldsOf(await receiptImage({ provider: 'cbe', qr: null }));
    expect(cbeNoQr.reference).toMatch(/^FT26SYN/);
    if (/[OIL]/.test(cbeNoQr.reference!.slice(2))) expect(cbeNoQr.uncertain).toBe(true);
    // A PDF text layer is exact: never flagged.
    expect((await fieldsOf(await receiptPdf({ provider: 'cbe' }))).uncertain).toBeUndefined();
  }, 90_000);

  it('MC-REC-018: results do not depend on what the reader read before (fresh worker vs after a word check)', async () => {
    const { CASES } = await import('../../services/receipt-processor/cases.mjs');
    const bytes = await CASES.find((c) => c.id === 'R04')!.make(); // scanned PDF: mode 3 misread its payer digits
    const fresh = await createReader();
    try {
      const first = await fresh.read(bytes);
      await fresh.read(await receiptImage({ provider: 'telebirr' })); // runs reference word checks (they reset parameters)
      const again = await fresh.read(bytes);
      expect(again).toMatchObject({ ok: true, fields: first.ok ? first.fields : {} });
      expect(first).toMatchObject({ ok: true, fields: { reference: 'TBSYN1004', payerSuffix: '5678', amountMinor: 330000 } });
    } finally {
      await fresh.close();
    }
  }, 90_000);

  it('refuses unsafe or unsupported files with a specific error, without throwing', async () => {
    const enc = new TextEncoder();
    expect(await reader.read(await receiptPdf({ mode: 'encrypted' }))).toEqual({ ok: false, error: 'encrypted' });
    expect(await reader.read(await receiptPdf({ mode: 'pages', pages: LIMITS.pdfMaxPages! + 1 }))).toEqual({ ok: false, error: 'unsupported' });
    expect(await reader.read((await receiptPdf({ provider: 'cbe' })).subarray(0, 200))).toEqual({ ok: false, error: 'malformed' });
    expect(await reader.read(enc.encode('GIF89a not supported'))).toEqual({ ok: false, error: 'unsupported' });
    expect(await reader.read(new Uint8Array(LIMITS.maxBytes! + 1))).toEqual({ ok: false, error: 'too_large' });
    // Decompression bomb: a PNG header claiming 20000 x 20000 is refused before decoding.
    const bomb = await receiptImage({ provider: 'cbe' });
    new DataView(bomb.buffer, bomb.byteOffset).setUint32(16, 20_000);
    new DataView(bomb.buffer, bomb.byteOffset).setUint32(20, 20_000);
    expect(await reader.read(bomb)).toEqual({ ok: false, error: 'too_large' });
    const broken = (await receiptImage({ provider: 'cbe', format: 'jpeg' })).subarray(0, 400);
    expect((await reader.read(broken)).ok).toBe(false);
  }, 30_000);

  it('a job over its time limit returns timeout and the reader keeps working', async () => {
    const slow = await createReader({ jobMs: 1 });
    expect(await slow.read(await receiptImage({ provider: 'cbe' }))).toEqual({ ok: false, error: 'timeout' });
    expect(await slow.read(await receiptPdf({ provider: 'telebirr', mode: 'scanned' }))).toEqual({ ok: false, error: 'timeout' });
    // Regression: the abandoned job used to call OCR on the terminated worker and crash the process.
    await new Promise((r) => setTimeout(r, 2500));
    await slow.close();
    expect((await reader.read(await receiptImage({ provider: 'telebirr', format: 'jpeg' }))).ok).toBe(true);
  }, 30_000);

  it('output carries only permitted fields: no names, balances or raw text', () => {
    const f = permittedFields({ provider: 'cbe', reference: 'FT26SYN0001A', amountMinor: 300000, payerName: 'X', balance: 5, text: 'raw', status: 'Completed!', occurredAt: '<script>' });
    expect(f).toEqual({ provider: 'cbe', reference: 'FT26SYN0001A', amountMinor: 300000 });
  });
});
