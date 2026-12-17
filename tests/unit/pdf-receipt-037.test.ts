// MC-037: PDF receipts through the existing Mistral-led contract and router. FICTIONAL documents in the genuine layouts
// (tests/fixtures/pdf-037.ts); Mistral is MOCKED at fetch; the local engine is a mock. No network, no key, no bill.
import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error untyped .mjs
import { contractFields } from '../../services/receipt-processor/contract.mjs';
// @ts-expect-error untyped .mjs
import { markdownText } from '../../services/receipt-processor/extraction.mjs';
// @ts-expect-error untyped .mjs
import { CONTRACTS, createMistralOcr } from '../../services/receipt-processor/mistral.mjs';
// @ts-expect-error untyped .mjs
import { createRoutedReader } from '../../services/receipt-processor/routed.mjs';
// @ts-expect-error untyped .mjs
import { pdfPageCount } from '../../services/receipt-processor/sniff.mjs';
import { receiptPdf } from '../../services/receipt-processor/fixtures.mjs';
import { cbePdfPages, fictionalPdf, tbInvoicePages, v2CbePdf, v2TbInvoice } from '../fixtures/pdf-037.ts';
import type { Ann } from '../fixtures/mistral-012.ts';

const read = (a: Ann, pages: string[]) => contractFields(a, markdownText(pages.map((markdown) => ({ markdown }))));
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 3, 0, 0, 0, 6, 0]);

describe('037D: the receipt-v2 contract on the two PDF layouts', () => {
  it('native CBE PDF (2 pages, footer page, FT printed twice): principal not total, payer vs receiver suffix, no conflict', () => {
    const { fields, notes } = read(v2CbePdf(), cbePdfPages());
    expect(fields).toEqual({ provider: 'cbe', reference: 'FT26SYN0001A', amountMinor: 300000, feeMinor: 50, totalMinor: 300061, status: 'completed', occurredAt: 'Dec 12, 2026 3:48 PM', payerSuffix: '1111', receiverSuffix: '2065', direction: 'outgoing', currency: 'ETB' });
    expect(notes).toEqual([]);
  });

  it('image-only telebirr invoice: Invoice No. is the reference on a telebirr document, characters kept exactly (O and I, never 0 and 1)', () => {
    const { fields, notes } = read(v2TbInvoice(), tbInvoicePages());
    expect(fields).toMatchObject({ provider: 'telebirr', reference: 'QAG3O3IIK1', amountMinor: 300000, feeMinor: 522, totalMinor: 300600, status: 'completed', receiverSuffix: '8269', payerSuffix: '1111', currency: 'ETB', occurredAt: '16-12-2026 23:56:26' });
    expect([fields.uncertain, fields.conflict]).toEqual([undefined, undefined]);
    expect(notes).toEqual([]);
    // Settled Amount is the principal; the total paid (3,006) never stands in for it.
    expect(fields.amountMinor).not.toBe(fields.totalMinor);
  });

  it('the invoice label is accepted ONLY where printed text names telebirr; elsewhere it still asks the customer', () => {
    for (const a of [v2TbInvoice({ provider: 'unknown', provider_evidence: null }), v2TbInvoice({ provider: 'other', provider_evidence: null })]) {
      const md = tbInvoicePages().map((p) => p.replace(/telebirr/gi, 'wallet').replace(/ethio telecom/gi, 'provider'));
      const { fields, notes } = read(a, md);
      expect(fields.uncertain).toBe(true);
      expect(notes).toContain('reference_label_not_transaction');
    }
    // A CBE document still needs its FT, whatever an invoice line says.
    expect(read(v2CbePdf({ reference: 'QAG3O3IIK1', reference_label: 'Invoice No.' }), [cbePdfPages()[0] + '\n| Invoice No. | QAG3O3IIK1 |']).fields.reference).toBeUndefined();
  });

  it('ambiguous characters: model uncertainty or a confusable twin in the text flags it; the value is never repaired', () => {
    const u = read(v2TbInvoice({ uncertain_fields: ['reference'] }), tbInvoicePages()).fields;
    expect([u.reference, u.uncertain]).toEqual(['QAG3O3IIK1', true]);
    const twin = read(v2TbInvoice(), [tbInvoicePages()[0] + '\nQAG303IIK1']).fields; // the same number with 0 for O printed elsewhere
    expect([twin.reference, twin.uncertain]).toEqual(['QAG3O3IIK1', true]);
  });

  it('two different FT references in one document are two transactions: conflict, no reference (D-112); a repeat of the same FT is fine', () => {
    const two = read(v2CbePdf(), cbePdfPages({ ft2: 'FT26SYN0002B' }));
    expect(two.fields).toMatchObject({ conflict: true, reasons: expect.arrayContaining(['reference_conflict']) });
    expect(two.fields.reference).toBeUndefined();
    expect(two.notes).toContain('multiple_ft_references');
    // a second receipt page appended (another transaction) is caught the same way
    expect(read(v2CbePdf(), [...cbePdfPages(), cbePdfPages({ ft: 'FT26SYN0003C' })[0]!]).fields.conflict).toBe(true);
    // a link token never counts as a second reference
    expect(read(v2CbePdf(), [cbePdfPages()[0] + '\nhttps://mbreciept.cbe.com.et/FT26SYN9999Z']).fields).toMatchObject({ reference: 'FT26SYN0001A' });
  });

  it('conflicting pages: amounts the document states twice differently are withheld; a contradictory reference is a conflict', () => {
    const amt = read(v2CbePdf({ contradictions: ['principal'] }), cbePdfPages()).fields;
    expect([amt.reference, amt.amountMinor, amt.reasons]).toEqual(['FT26SYN0001A', undefined, expect.arrayContaining(['amount_conflict'])]);
    expect(read(v2TbInvoice({ contradictions: ['reference'] }), tbInvoicePages()).fields).toMatchObject({ conflict: true });
    // fee + VAT + fund do not add up to the printed total: nothing is chosen
    const bad = read(v2CbePdf({ total_debited: '3,001.00 ETB' }), cbePdfPages({ total: '3,001.00' })).fields;
    expect([bad.amountMinor, bad.reasons]).toEqual([undefined, expect.arrayContaining(['amount_conflict'])]);
  });

  it('missing information is absent, never invented; a footer-only document yields nothing to submit', () => {
    const none = read(v2CbePdf({ reference: null, reference_label: null, transaction_status: null, payer_account_suffix: null, transaction_date: null }), cbePdfPages()).fields;
    expect(none.reference).toBeUndefined();
    expect([none.status, none.payerSuffix, none.occurredAt]).toEqual([undefined, undefined, undefined]);
    expect(none.reasons).toEqual(expect.arrayContaining(['no_reference', 'status_missing']));
    const footer = read(v2CbePdf({ reference: null, principal: null, total_debited: null, service_fee: null, vat: null, other_charges: [], receiving_account_suffix: null, payer_account_suffix: null }), [cbePdfPages()[1]!]).fields;
    expect([footer.reference, footer.amountMinor, footer.receiverSuffix]).toEqual([undefined, undefined, undefined]);
  });

  it('currency: Birr and ETB are the same; anything else withholds every amount', () => {
    expect(read(v2TbInvoice(), tbInvoicePages()).fields.currency).toBe('ETB');
    const usd = read(v2TbInvoice({ currency: 'USD', principal: '3,000 USD' }), tbInvoicePages().map((p) => p.replace(/Birr/g, 'USD'))).fields;
    expect(usd.amountMinor).toBeUndefined();
  });

  it('failed status is reported as printed (evidence only: approval still needs the merchant credit)', () => {
    expect(read(v2TbInvoice({ transaction_status: 'Failed' }), tbInvoicePages({ status: 'Failed' })).fields.status).toBe('failed');
  });
});

describe('037C: the original PDF goes to Mistral directly, only the pages it has', () => {
  it('page count from the bytes: genuine-style PDFs exact; object streams or no page objects = unknown', async () => {
    expect([pdfPageCount(fictionalPdf(1)), pdfPageCount(fictionalPdf(2)), pdfPageCount(fictionalPdf(5))]).toEqual([1, 2, 5]);
    expect([pdfPageCount(fictionalPdf(2, { objStm: true })), pdfPageCount(new TextEncoder().encode('%PDF-1.7\n'))]).toEqual([null, null]);
    // the processor's own synthetic PDFs (native text and scanned): one page each
    expect([pdfPageCount(await receiptPdf({ provider: 'cbe' })), pdfPageCount(await receiptPdf({ provider: 'telebirr', mode: 'scanned' }))]).toEqual([1, 1]);
  });

  it('one request per document: document_url data URL of the original bytes, pages = those that exist (capped), budget counted per page', async () => {
    const bodies: { pages?: number[]; document: { type: string; document_url?: string } }[] = [];
    const reserved: number[] = [];
    const managed = createMistralOcr({
      apiKey: 'k-NOT-REAL-0123456789', sleep: async () => {}, contract: CONTRACTS.mistral,
      budget: { reserve: (p: number) => (reserved.push(p), { id: 'r' }), settle: () => {}, release: () => {}, snapshot: () => ({}) },
      fetchImpl: vi.fn(async (_u: unknown, init: RequestInit) => {
        bodies.push(JSON.parse(String(init.body)));
        return new Response(JSON.stringify({ pages: cbePdfPages().map((markdown, index) => ({ index, markdown })), usage_info: { pages_processed: 2 }, document_annotation: JSON.stringify(v2CbePdf()) }), { status: 200 });
      }),
    });
    for (const pdf of [fictionalPdf(1), fictionalPdf(2), fictionalPdf(7), fictionalPdf(2, { objStm: true })]) expect((await managed.read(pdf, 'pdf')).ok).toBe(true);
    expect(bodies.map((b) => b.pages)).toEqual([[0], [0, 1], [0, 1, 2], [0, 1, 2]]);
    expect(reserved).toEqual([1, 2, 3, 3]);
    expect(bodies.every((b) => b.document.type === 'document_url' && b.document.document_url!.startsWith('data:application/pdf;base64,JVBERi0'))).toBe(true); // %PDF- as sent, not rendered
    expect(bodies).toHaveLength(4); // one request each, no second OCR call
  });
});

describe('037F: MISTRAL_FAILURE_FALLBACK=local (router fallback on_failure): local reading only when Mistral itself failed', () => {
  const reply = (ann: Ann, pages: string[]) => new Response(JSON.stringify({ pages: pages.map((markdown, index) => ({ index, markdown })), usage_info: { pages_processed: pages.length }, document_annotation: JSON.stringify(ann) }), { status: 200 });
  function setup(respond: () => Response, local: (bytes: Uint8Array, opts: { nativeOnly?: boolean }) => unknown = () => ({ ok: true, fields: { provider: 'telebirr', reference: 'QALOCAL001', amountMinor: 300000 } })) {
    const managed = createMistralOcr({ apiKey: 'k-NOT-REAL-0123456789', sleep: async () => {}, contract: CONTRACTS.mistral, fetchImpl: vi.fn(async () => respond()) });
    const engine = { read: vi.fn(async (b: Uint8Array, o: { nativeOnly?: boolean }) => local(b, o)), close: async () => {} };
    return { r: createRoutedReader({ local: engine, managed, fallback: 'on_failure', mode: 'mistral' }), engine };
  }
  const timeout = () => {
    throw Object.assign(new Error('t'), { name: 'TimeoutError' });
  };

  it('Mistral success (complete or not): the local engine is never called; an incomplete answer asks the customer, as before', async () => {
    const ok = setup(() => reply(v2TbInvoice(), tbInvoicePages()));
    expect((await ok.r.read(fictionalPdf(1))).diagnostics).toMatchObject({ route: 'managed', workerAction: 'submit_reference' });
    const partial = setup(() => reply(v2TbInvoice({ reference: null }), tbInvoicePages()));
    expect((await partial.r.read(PNG)).diagnostics).toMatchObject({ route: 'manual_review', workerAction: 'ask_reference', recovery: { attempted: false, skipped: 'failure_only' } });
    expect([ok.engine.read.mock.calls.length, partial.engine.read.mock.calls.length, ok.r.health().outcomes.localReads]).toEqual([0, 0, 0]);
  });

  it.each([
    ['temporary error (503)', () => new Response('{}', { status: 503 }), 'server_error'],
    ['timeout', timeout, 'timeout'],
    ['unusable reply', () => reply({ ...v2TbInvoice(), schema_version: 'receipt-v1' }, tbInvoicePages()), 'invalid_response'],
  ])('%s: screenshot -> local OCR; native PDF -> its text layer first', async (_n, respond, error) => {
    const img = setup(respond as () => Response);
    expect((await img.r.read(PNG)).diagnostics).toMatchObject({ route: 'local_ocr_fallback', workerAction: 'submit_reference', managed: { error }, fallback: { attempted: true, source: 'ocr' } });
    const pdf = setup(respond as () => Response);
    expect((await pdf.r.read(fictionalPdf(2))).diagnostics).toMatchObject({ route: 'local_native_fallback', fallback: { source: 'native' } });
    expect(pdf.engine.read.mock.calls.map(([, o]) => !!o.nativeOnly)).toEqual([true]);
  });

  it('scanned PDF: no text layer -> local OCR; both routes failing -> the customer types the reference (never a payment decision)', async () => {
    const scanned = setup(timeout, (_b, o) => (o.nativeOnly ? { ok: false, error: 'no_text_layer' } : { ok: true, fields: { reference: 'QALOCAL002' } }));
    expect((await scanned.r.read(fictionalPdf(1))).diagnostics).toMatchObject({ route: 'local_ocr_fallback', fallback: { source: 'ocr' } });
    expect(scanned.engine.read.mock.calls.map(([, o]) => !!o.nativeOnly)).toEqual([true, false]);
    const both = setup(timeout, () => ({ ok: false, error: 'unreadable' }));
    expect(await both.r.read(PNG)).toMatchObject({ ok: false, error: 'unreadable', diagnostics: { route: 'manual_review', workerAction: 'ask_reference' } });
  });

  it('the layered recovery stays refused in the Mistral-led mode; default (none) is unchanged', () => {
    const m = { read: vi.fn(), health: () => ({}), cacheTag: 't' };
    expect(() => createRoutedReader({ local: { read: vi.fn(), close: async () => {} }, managed: m, fallback: 'local', mode: 'mistral' })).toThrow(/no local engine/);
    expect(() => createRoutedReader({ local: { read: vi.fn(), close: async () => {} }, managed: m, fallback: 'none', mode: 'mistral' })).not.toThrow();
  });
});
