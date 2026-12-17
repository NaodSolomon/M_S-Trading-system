// MC-037P (founder decision): telebirr PDF receipt profile. 10-character rule for Mistral-read telebirr PDF references only, QR
// comparison and printed-number corroboration, nothing repaired. FICTIONAL values; Mistral MOCKED at fetch; the local check is a fake.
import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error untyped .mjs
import { CONTRACT_PDF_PROMPT, CONTRACT_PROMPT, telebirrPdfReference } from '../../services/receipt-processor/contract.mjs';
// @ts-expect-error untyped .mjs
import { CONTRACTS, createMistralOcr } from '../../services/receipt-processor/mistral.mjs';
// @ts-expect-error untyped .mjs
import { createRoutedReader, noLocalEngine } from '../../services/receipt-processor/routed.mjs';
import { telebirrQrReference, tenCharTokens } from '../../services/receipt-processor/reader.mjs';
import { cbePdfPages, fictionalPdf, tbInvoicePages, tbQr, v2CbePdf, v2TbInvoice } from '../fixtures/pdf-037.ts';
import { TB_MD, v2Tb } from '../fixtures/receipt-v2.ts';
import type { Ann } from '../fixtures/mistral-012.ts';

const REF = 'QAG3O3IIK1'; // the fictional invoice number of tbInvoicePages()
const MISREAD = 'QAG3O3HK1'; // the 037O failure shape: two letters I read as one H (9 characters)
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 3, 0, 0, 0, 6, 0]);
const base = { provider: 'telebirr', amountMinor: 300000, totalMinor: 300600, receiverSuffix: '8269', status: 'completed', currency: 'ETB' };

describe('037P: the telebirr receipt QR', () => {
  it('returns the length-prefixed 10-character transaction number exactly', () => {
    expect(telebirrQrReference(tbQr(REF))).toBe(REF);
  });
  it('anything else is null: never guessed, cut or padded', () => {
    for (const q of [null, '', 'https://example.invalid/receipt/QAG3O3IIK1', REF, Buffer.from('not hex at all, just text').toString('base64'), tbQr(REF, { twice: true }), tbQr('QAG3O3IIK'), tbQr('qag3o3iik1'), tbQr(REF, { tag: 0x01 }), tbQr(REF, { len: 0x0b }), 'A'.repeat(500)]) {
      expect(telebirrQrReference(q), String(q).slice(0, 30)).toBeNull();
    }
  });
  it('printed candidates are the 10-character tokens of the text', () => {
    expect(tenCharTokens('Invoice No. QAG303IIK1 | TIN 0000000000 | 16-12-2026')).toEqual(['QAG303IIK1', '0000000000']);
  });
});

describe('037P: telebirr PDF reference decision (contract.mjs)', () => {
  const decide = (fields: Record<string, unknown>, check: unknown) => telebirrPdfReference(fields, check);

  it('the 037O misreading without any local check is withheld (the customer types it), never submitted', () => {
    const r = decide({ ...base, reference: MISREAD }, null);
    expect([r.fields.reference, r.fields.uncertain, r.fields.reasons, r.notes]).toEqual([undefined, true, ['reference_uncertain'], ['telebirr_pdf_reference_not_10']]);
    expect(decide({ ...base, reference: `${REF}X` }, null).fields.reference).toBeUndefined(); // 11: not cut to 10
  });

  it('a 10-character reference without a QR is kept as before; a missing one stays missing', () => {
    expect(decide({ ...base, reference: REF }, null)).toEqual({ fields: { ...base, reference: REF }, notes: ['telebirr_pdf_no_qr'] });
    expect(decide({ ...base, reference: REF }, { qr: null, printed: [] }).fields.reference).toBe(REF);
    expect(decide({ ...base, reasons: ['no_reference'] }, null).fields.reference).toBeUndefined();
  });

  it('QR equal to Mistral: confirmed, and a model doubt is lifted (two independent readings agree)', () => {
    expect(decide({ ...base, reference: REF }, { qr: REF })).toEqual({ fields: { ...base, reference: REF, reasons: [] }, notes: ['telebirr_pdf_qr_confirms'] });
    expect(decide({ ...base, reference: REF, uncertain: true, reasons: ['reference_uncertain'] }, { qr: REF }).fields).toEqual({ ...base, reference: REF, reasons: [] });
  });

  it('QR different from Mistral (also at the same length): the QR value only when the printed number agrees with it', () => {
    for (const m of [MISREAD, 'QAG303IIK1', 'QAG3O3IIKI']) {
      const r = decide({ ...base, reference: m }, { qr: REF, printed: ['0000000000', 'QAG303IIK1'] }); // OCR read O as 0: same glyphs
      expect([r.fields.reference, r.fields.uncertain, r.notes]).toEqual([REF, undefined, ['telebirr_pdf_qr_over_mistral_printed_agrees']]);
    }
  });

  it('QR and Mistral disagree and the printed number does not corroborate the QR: conflict, the customer types it', () => {
    for (const printed of [[], ['QAG3O3HK1X'], [MISREAD], ['QBG3O3IIK1']]) {
      const r = decide({ ...base, reference: MISREAD }, { qr: REF, printed });
      expect([r.fields.reference, r.fields.conflict, r.fields.reasons, r.notes]).toEqual([undefined, true, ['reference_conflict'], ['telebirr_pdf_qr_unconfirmed']]);
    }
  });

  it('Mistral found no reference: recovered from the QR only with printed agreement', () => {
    expect(decide({ ...base, reasons: ['no_reference'] }, { qr: REF, printed: [REF] })).toEqual({ fields: { ...base, reference: REF, reasons: [] }, notes: ['telebirr_pdf_qr_recovered_printed_agrees'] });
    const no = decide({ ...base, reasons: ['no_reference'] }, { qr: REF, printed: ['ZZZZZZZZZZ'] });
    expect([no.fields.reference, no.fields.uncertain, no.fields.conflict]).toEqual([undefined, true, undefined]);
  });

  it('a contradiction the model saw in the document stays with the customer; the amounts are never touched', () => {
    const c = { ...base, conflict: true, reasons: ['reference_conflict'] };
    expect(decide(c, { qr: REF, printed: [REF] })).toEqual({ fields: c, notes: ['telebirr_pdf_contradiction_kept'] });
    expect(decide({ ...base, reference: MISREAD }, { qr: REF, printed: [REF] }).fields).toMatchObject({ amountMinor: 300000, totalMinor: 300600, receiverSuffix: '8269' });
  });
});

describe('037P: routing (Mistral-led mode, mocked Mistral, fake local check)', () => {
  const reply = (ann: Ann, pages: string[]) => new Response(JSON.stringify({ model: 'mistral-ocr-4-1', pages: pages.map((markdown, index) => ({ index, markdown })), usage_info: { pages_processed: pages.length }, document_annotation: JSON.stringify(ann) }), { status: 200 });
  const setup = (ann: Ann, pages: string[], check?: unknown, mode = 'mistral') => {
    const bodies: { document_annotation_prompt: string }[] = [];
    const managed = createMistralOcr({ apiKey: 'k-NOT-REAL-0123456789', sleep: async () => {}, contract: mode === 'mistral' ? CONTRACTS.mistral : CONTRACTS.legacy, fetchImpl: vi.fn(async (_u: unknown, init: RequestInit) => (bodies.push(JSON.parse(String(init.body))), reply(ann, pages))) });
    const verifier = { read: vi.fn(async () => check ?? { ok: false, error: 'timeout' }), close: async () => {} };
    const r = createRoutedReader({ local: noLocalEngine(), managed, fallback: 'none', mode, verifier: check === undefined ? null : verifier });
    return { r, verifier, bodies };
  };
  // Mistral's annotation with the 037O misreading, on a page whose OCR text shows the same misreading (as the genuine reply did).
  const misreadPages = tbInvoicePages({ ref: MISREAD });

  it('the 037O misreading is no longer submitted: no local check -> ask; local check -> the QR value with printed agreement', async () => {
    const none = setup(v2TbInvoice({ reference: MISREAD }), misreadPages);
    const a = await none.r.read(fictionalPdf(1));
    expect([a.fields.reference, a.diagnostics.workerAction, a.diagnostics.telebirrPdf.outcome]).toEqual([undefined, 'ask_reference', 'telebirr_pdf_reference_not_10']);
    const ok = setup(v2TbInvoice({ reference: MISREAD }), misreadPages, { ok: true, telebirrPdf: { qr: REF, printed: ['QAG303IIK1'] } });
    const b = await ok.r.read(fictionalPdf(1));
    expect([b.fields.reference, b.diagnostics.workerAction, b.diagnostics.telebirrPdf.qrDecoded]).toEqual([REF, 'submit_reference', true]);
    expect(ok.verifier.read).toHaveBeenCalledWith(expect.any(Uint8Array), expect.objectContaining({ telebirrPdf: { confirm: MISREAD } }));
    const bad = setup(v2TbInvoice({ reference: MISREAD }), misreadPages, { ok: true, telebirrPdf: { qr: REF, printed: [] } });
    expect((await bad.r.read(fictionalPdf(1))).diagnostics).toMatchObject({ route: 'manual_review', workerAction: 'ask_reference' });
  });

  it('a failed local check (timeout, crash) falls back to the format check only', async () => {
    const s = setup(v2TbInvoice(), tbInvoicePages(), { ok: false, error: 'timeout' });
    const out = await s.r.read(fictionalPdf(1));
    expect([out.fields.reference, out.diagnostics.workerAction, out.diagnostics.telebirrPdf.checked]).toEqual([REF, 'submit_reference', false]);
  });

  it('only telebirr PDFs in the Mistral-led mode are checked: telebirr screenshot, CBE PDF and legacy mode never call it', async () => {
    const check = { ok: true, telebirrPdf: { qr: 'QZZZZZZZZZ', printed: [] } };
    const shot = setup(v2Tb({ reference: 'QAS7K2M9P' }), [TB_MD], check); // a 9-character screenshot reference: no new rule there
    const s = await shot.r.read(PNG);
    expect(shot.verifier.read).not.toHaveBeenCalled();
    expect(s.diagnostics.telebirrPdf).toBeUndefined();
    const cbe = setup(v2CbePdf(), cbePdfPages(), check);
    expect((await cbe.r.read(fictionalPdf(2))).fields.reference).toBe('FT26SYN0001A');
    expect(cbe.verifier.read).not.toHaveBeenCalled();
  });

  it('the PDF instruction goes to PDFs only: a screenshot request carries exactly the previous prompt', async () => {
    const s = setup(v2Tb(), [TB_MD]);
    await s.r.read(PNG);
    await s.r.read(fictionalPdf(1));
    expect(s.bodies[0]!.document_annotation_prompt).toBe(CONTRACT_PROMPT);
    expect(s.bodies[1]!.document_annotation_prompt).toBe(`${CONTRACT_PROMPT}\n${CONTRACT_PDF_PROMPT}`);
    expect(CONTRACT_PDF_PROMPT).toMatch(/Invoice No\./);
    expect(CONTRACT_PDF_PROMPT).not.toMatch(/\b10\b|ten/i); // no expected length: the model must not shape a reading to fit one
    expect(createMistralOcr({ apiKey: 'k-NOT-REAL', contract: CONTRACTS.legacy }).cacheTag).toMatch(/\|receipt-v1\|/); // legacy untouched
  });
});
