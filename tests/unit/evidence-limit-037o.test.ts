// MC-037O: the receipt-v2 reply validator must accept every field_evidence list the contract allows (one entry per filled field,
// 15 fields, a field printed twice may appear twice) while keeping every other bound. FICTIONAL values; Mistral MOCKED at fetch.
import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error untyped .mjs
import { contractFields, CONTRACT_FIELDS, CONTRACT_SCHEMA } from '../../services/receipt-processor/contract.mjs';
// @ts-expect-error untyped .mjs
import { markdownText, RECEIPT_SCHEMA, validateAgainst } from '../../services/receipt-processor/extraction.mjs';
// @ts-expect-error untyped .mjs
import { CONTRACTS, createMistralOcr } from '../../services/receipt-processor/mistral.mjs';
// @ts-expect-error untyped .mjs
import { createRoutedReader, noLocalEngine } from '../../services/receipt-processor/routed.mjs';
import { cbePdfPages, fictionalPdf, tbInvoicePages, v2CbePdf, v2TbInvoice } from '../fixtures/pdf-037.ts';
import { CBE_MD, v2Cbe } from '../fixtures/receipt-v2.ts';
import type { Ann } from '../fixtures/mistral-012.ts';

const FIELDS = CONTRACT_FIELDS as string[];
const evidence = (fields: string[]) => fields.map((field) => ({ field, text: `printed ${field}` }));
const valid = (a: Ann) => validateAgainst(CONTRACT_SCHEMA, JSON.stringify(a));
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 3, 0, 0, 0, 6, 0]);

describe('037O: field_evidence bound derived from the contract field list', () => {
  it('the contract has 15 evidence fields', () => {
    expect(FIELDS).toHaveLength(15);
  });

  it('12 evidence items (the old limit) are accepted', () => {
    expect(valid(v2CbePdf({ field_evidence: evidence(FIELDS.slice(0, 12)) })).ok).toBe(true);
  });

  it('a detailed receipt with 15 evidence items (every schema-defined field once) is accepted', () => {
    expect(valid(v2CbePdf({ field_evidence: evidence(FIELDS) }))).toMatchObject({ ok: true });
  });

  it('every schema-defined field may carry evidence, including a field printed twice (FT printed twice, several charge lines)', () => {
    for (const f of FIELDS) expect(valid(v2CbePdf({ field_evidence: evidence([f]) })).ok, f).toBe(true);
    expect(valid(v2CbePdf({ field_evidence: evidence([...FIELDS, ...FIELDS]) })).ok).toBe(true); // 30 = two per field
    expect(valid(v2CbePdf({ uncertain_fields: FIELDS, contradictions: FIELDS })).ok).toBe(true); // the same enum-keyed lists
  });

  it('malformed evidence is still rejected', () => {
    const bad: unknown[] = [
      [{ field: 'price', text: 'x' }], // not a contract field
      [{ field: 'reference' }], // text missing
      [{ field: 'reference', text: 'x', page: 1 }], // extra key
      [{ field: 'reference', text: 12 }], // wrong type
      [{ field: 'reference', text: 'A'.repeat(241) }], // string too long
      ['reference'], // not an object
      'reference', // not an array
    ];
    for (const field_evidence of bad) expect(valid(v2CbePdf({ field_evidence })).ok, JSON.stringify(field_evidence).slice(0, 40)).toBe(false);
  });

  it('oversized replies are still rejected; arrays that are not keyed by the field list keep the old bound of 12', () => {
    const over = valid(v2CbePdf({ field_evidence: evidence([...FIELDS, ...FIELDS, 'reference']) })); // 31
    expect(over).toMatchObject({ ok: false, errors: ['$.field_evidence: too many items'] });
    expect(valid(v2CbePdf({ uncertain_fields: [...FIELDS, ...FIELDS, 'reference'] })).ok).toBe(false);
    expect(valid(v2CbePdf({ other_charges: Array.from({ length: 13 }, () => ({ label: 'fee', amount: '0.01 ETB' })) })).ok).toBe(false);
    expect(valid(v2CbePdf({ other_charges: Array.from({ length: 12 }, () => ({ label: 'fee', amount: '0.01 ETB' })) })).ok).toBe(true);
    // Legacy (route-v6) schema: its free-text list is unchanged at 12.
    const legacy = Object.fromEntries(Object.keys(RECEIPT_SCHEMA.properties).map((k) => [k, null]));
    expect(validateAgainst(RECEIPT_SCHEMA, JSON.stringify({ ...legacy, supporting_text: Array(13).fill('x') })).errors).toContain('$.supporting_text: too many items');
  });

  it('accepting more evidence changes no result: the deterministic checks give the same fields, conflicts are still withheld', () => {
    const md = markdownText(cbePdfPages().map((markdown) => ({ markdown })));
    const plain = contractFields(v2CbePdf(), md);
    expect(contractFields(v2CbePdf({ field_evidence: evidence([...FIELDS, ...FIELDS]) }), md)).toEqual(plain);
    const amounts = contractFields(v2CbePdf({ field_evidence: evidence(FIELDS), contradictions: ['principal'] }), md);
    expect(amounts.fields.amountMinor).toBeUndefined();
    expect(amounts.fields.reasons).toContain('amount_conflict');
    const ref = contractFields(v2CbePdf({ field_evidence: evidence(FIELDS), contradictions: ['reference'] }), md);
    expect([ref.fields.reference, ref.fields.conflict]).toEqual([undefined, true]);
    // Printed principal + charges != printed total: no principal, no total.
    const sum = contractFields(v2CbePdf({ field_evidence: evidence(FIELDS), total_debited: '3,000.62 ETB' }), markdownText(cbePdfPages({ total: '3,000.62' }).map((markdown) => ({ markdown }))));
    expect([sum.fields.amountMinor, sum.fields.totalMinor]).toEqual([undefined, undefined]);
    expect(sum.fields.reasons).toContain('amount_conflict');
  });
});

describe('037O: screenshots and PDFs through the Mistral-only route with full evidence (mocked replies)', () => {
  const reply = (ann: Ann, pages: string[]) => new Response(JSON.stringify({ model: 'mistral-ocr-4-1', pages: pages.map((markdown, index) => ({ index, markdown })), usage_info: { pages_processed: pages.length }, document_annotation: JSON.stringify(ann) }), { status: 200 });
  const route = (respond: () => Response) => {
    const fetchImpl = vi.fn(async () => respond());
    const managed = createMistralOcr({ apiKey: 'k-NOT-REAL-0123456789', sleep: async () => {}, contract: CONTRACTS.mistral, fetchImpl });
    return { r: createRoutedReader({ local: noLocalEngine(), managed, fallback: 'none', mode: 'mistral' }), fetchImpl };
  };

  it('native CBE PDF, telebirr image PDF and CBE screenshot with 15 evidence items: submitted, one request each', async () => {
    const cases: [Uint8Array, Ann, string[], Record<string, unknown>][] = [
      [fictionalPdf(2), v2CbePdf({ field_evidence: evidence(FIELDS) }), cbePdfPages(), { reference: 'FT26SYN0001A', amountMinor: 300000, totalMinor: 300061 }],
      [fictionalPdf(1), v2TbInvoice({ field_evidence: evidence([...FIELDS, 'other_charges', 'reference']) }), tbInvoicePages(), { reference: 'QAG3O3IIK1', amountMinor: 300000, totalMinor: 300600 }],
      [PNG, v2Cbe({ field_evidence: evidence(FIELDS) }), [CBE_MD], { reference: 'FT26SYN0001A', amountMinor: 300000 }],
    ];
    for (const [bytes, ann, pages, fields] of cases) {
      const s = route(() => reply(ann, pages));
      const out = await s.r.read(bytes);
      expect(out).toMatchObject({ ok: true, fields, diagnostics: { route: 'managed', workerAction: 'submit_reference' } });
      expect(s.fetchImpl).toHaveBeenCalledTimes(1);
    }
  });

  it('an oversized evidence list is still an invalid reply: the customer types the reference, no second request', async () => {
    const s = route(() => reply(v2CbePdf({ field_evidence: evidence([...FIELDS, ...FIELDS, 'reference']) }), cbePdfPages()));
    const out = await s.r.read(fictionalPdf(2));
    expect([out.ok, out.diagnostics.workerAction, out.diagnostics.managed.error]).toEqual([false, 'ask_reference', 'invalid_response']);
    expect(s.fetchImpl).toHaveBeenCalledTimes(1);
  });
});
