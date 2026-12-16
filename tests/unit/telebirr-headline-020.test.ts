// MC-LIVE-CORRECTIONS-020 WO-02: the genuine telebirr mobile screen (16 Dec 2026, about 15:26 EAT) prints a large signed headline amount
// with no label, then Transaction Time / Type / To / Number, "Service Fee: -6.00 ETB", a QR code and a Finished button; no principal line,
// no total line, and the telebirr branding is graphical (no naming text). Release 019C read that headline as the principal (300600).
// Every value below is FICTIONAL (reference, name, time, amounts); no genuine receipt or identifier is used.
import { describe, expect, it } from 'vitest';
import { receiptEvidenceReasons } from '../../packages/domain/src/index.ts';
// @ts-expect-error untyped .mjs
import { annotationToFields, markdownText } from '../../services/receipt-processor/extraction.mjs';
// @ts-expect-error untyped .mjs
import { mergeRecovery } from '../../services/receipt-processor/routed.mjs';
import { tbAnn, type Ann } from '../fixtures/mistral-012.ts';

/** The genuine screen's structure as OCR markdown, fictional values. */
export const screen = (o: { headline?: string; fee?: string | null; ref?: string; extra?: string[] } = {}) =>
  ['Successful', `# ${o.headline ?? '-3,006.00 (ETB)'}`, 'Transaction Time: 16/12/2026 15:26:10', 'Transaction Type: Transfer Money', 'Transaction To: SAMPLE MERCHANT', `Transaction Number: ${o.ref ?? 'QAH3D5K7M2'}`,
    ...(o.fee === null ? [] : [`Service Fee: ${o.fee ?? '-6.00 ETB'}`]), ...(o.extra ?? []), 'Finished'].join('\n');
/** What the managed engine plausibly returned for it: the headline in principal_amount with no label, no total, no provider. */
export const headlineAnn = (over: Ann = {}): Ann =>
  tbAnn({ provider: 'unknown', provider_evidence: null, reference: 'QAH3D5K7M2', reference_visible_text: 'Transaction Number: QAH3D5K7M2', stated_status: 'Successful', currency: 'ETB',
    principal_amount: '-3,006.00 (ETB)', principal_label: null, service_fee: '-6.00 ETB', total_debit: null, transaction_date: '16/12/2026', transaction_time: '15:26:10', receiver_account_suffix: null, ...over });
const read = (ann: Ann, md: string) => annotationToFields(ann, markdownText([{ markdown: md }]));

describe('MC-LIVE-CORRECTIONS-020: the genuine telebirr layout (unlabelled headline amount, separate service fee)', () => {
  it('reproduction: headline -3,006.00, fee -6.00 -> amountMinor none, totalMinor 300600, feeMinor 600 (019C produced amountMinor 300600)', () => {
    const { fields, notes } = read(headlineAnn(), screen());
    expect(fields.amountMinor).toBeUndefined();
    expect(fields).toMatchObject({ reference: 'QAH3D5K7M2', totalMinor: 300600, feeMinor: 600, status: 'successful' });
    expect(fields.uncertain).toBeUndefined();
    expect(fields.conflict).toBeUndefined();
    expect(fields.provider).toBeUndefined(); // graphical branding is not naming text: still provider_unknown, never assumed telebirr
    expect(fields.reasons).toEqual(expect.arrayContaining(['provider_unknown', 'amount_inconsistent']));
    expect(notes).toContain('headline_debit_is_total');
    // The Worker's evidence check: a 3,006.00 total against a 3,000.00 price is within the receipt-total tolerance, so it contradicts nothing.
    expect(receiptEvidenceReasons(300000, fields)).toEqual([]);
    // Under 019C the same reading gave amountMinor 300600 -> receipt_principal_mismatch:
    expect(receiptEvidenceReasons(300000, { amountMinor: 300600 })).toEqual(['receipt_principal_mismatch']);
  });
  it('other headline amounts and fees are read as printed: nothing hard-coded, nothing subtracted', () => {
    const f = read(headlineAnn({ principal_amount: '-5,012.50 (ETB)', service_fee: '-12.50 ETB' }), screen({ headline: '-5,012.50 (ETB)', fee: '-12.50 ETB' })).fields;
    expect(f).toMatchObject({ totalMinor: 501250, feeMinor: 1250 });
    expect(f.amountMinor).toBeUndefined();
    const g = read(headlineAnn({ principal_amount: '−3,002.00 ETB', service_fee: '−2.00 ETB' }), screen({ headline: '−3,002.00 ETB', fee: '−2.00 ETB' })).fields; // U+2212 minus
    expect(g).toMatchObject({ totalMinor: 300200, feeMinor: 200 });
  });
  it('a total far from the price still contradicts the payment (a genuine contradiction is never discarded)', () => {
    const f = read(headlineAnn({ principal_amount: '-2,006.00 (ETB)' }), screen({ headline: '-2,006.00 (ETB)' })).fields;
    expect(f.totalMinor).toBe(200600);
    expect(receiptEvidenceReasons(300000, f)).toEqual(['receipt_total_out_of_tolerance']);
  });
  it('a label the model invents (not printed) or a printed label that is not a principal label does not make the headline a principal', () => {
    expect(read(headlineAnn({ principal_label: 'Amount' }), screen()).fields).toMatchObject({ totalMinor: 300600 }); // "Amount" is not on this page
    const t = read(headlineAnn({ principal_label: 'Transfer Money' }), screen()).fields; // printed, but it is the transaction type
    expect(t.amountMinor).toBeUndefined();
    expect(t.totalMinor).toBe(300600);
  });
  it('an explicitly labelled principal is kept, with its labelled total and fee', () => {
    const md = ['telebirr', 'Transaction Number: QAH3D5K7M2', 'Transaction Amount: -3,000.00 (ETB)', 'Service Fee: -6.00 (ETB)', 'Total Paid Amount: -3,006.00 (ETB)', 'Transaction Status: Completed'].join('\n');
    const f = read(headlineAnn({ provider: 'telebirr', provider_evidence: 'telebirr', principal_amount: '-3,000.00 (ETB)', principal_label: 'Transaction Amount', service_fee: '-6.00 (ETB)', total_debit: '-3,006.00 (ETB)' }), md).fields;
    expect(f).toMatchObject({ provider: 'telebirr', amountMinor: 300000, feeMinor: 600, totalMinor: 300600 });
    // the model leaves the label out but the page labels the same number: the deterministic parser's labelled reading confirms it
    expect(read(headlineAnn({ provider: 'telebirr', provider_evidence: 'telebirr', principal_amount: '-3,000.00 (ETB)', principal_label: null, service_fee: '-6.00 (ETB)', total_debit: '-3,006.00 (ETB)' }), md).fields.amountMinor).toBe(300000);
  });
  it('an explicitly labelled total with the headline also in principal_amount: total kept, principal unknown', () => {
    const md = screen({ extra: ['Total Paid Amount: -3,006.00 (ETB)'] });
    const f = read(headlineAnn({ total_debit: '-3,006.00 (ETB)' }), md).fields;
    expect(f.amountMinor).toBeUndefined();
    expect(f.totalMinor).toBe(300600);
  });
  it('an explicitly labelled principal that is wrong stays the principal and contradicts (never reclassified as a total)', () => {
    const md = ['Transaction Number: QAH3D5K7M2', 'Transaction Amount: -3,006.00 (ETB)', 'Service Fee: -6.00 (ETB)', 'Transaction Status: Completed'].join('\n');
    const f = read(headlineAnn({ principal_amount: '-3,006.00 (ETB)', principal_label: 'Transaction Amount' }), md).fields;
    expect(f.amountMinor).toBe(300600);
    expect(f.totalMinor).toBeUndefined();
    expect(receiptEvidenceReasons(300000, f)).toEqual(['receipt_principal_mismatch']);
  });
  it('ambiguous headlines stay unknown (amount_missing, the existing fallback): no fee printed, a zero fee, or no debit sign', () => {
    for (const [ann, md] of [
      [headlineAnn({ service_fee: null }), screen({ fee: null })],
      [headlineAnn({ principal_amount: '-3,000.00 (ETB)', service_fee: '0.00 ETB' }), screen({ headline: '-3,000.00 (ETB)', fee: '0.00 ETB' })],
      [headlineAnn({ principal_amount: '3,006.00 ETB' }), screen({ headline: '3,006.00 ETB' })],
    ] as const) {
      const { fields, notes } = read(ann, md);
      expect(fields.amountMinor).toBeUndefined();
      expect(fields.totalMinor).toBeUndefined();
      expect(fields.reasons).toContain('amount_missing');
      expect(notes).toContain('principal_unlabelled');
      expect(fields.reference).toBe('QAH3D5K7M2'); // the reference still goes to the Worker; the merchant credit decides
    }
  });
  it('an account balance is never taken as the headline total', () => {
    const f = read(headlineAnn(), screen({ extra: ['Balance: 3,006.00 ETB'] })).fields;
    expect(f.amountMinor).toBeUndefined();
    expect(f.totalMinor).toBeUndefined();
  });
  it('a foreign currency is reported as foreign (amounts are withheld downstream, as before)', () => {
    expect(read(headlineAnn({ principal_amount: '-3,006.00 USD', service_fee: '-6.00 USD', currency: 'USD' }), screen({ headline: '-3,006.00 USD', fee: '-6.00 USD' })).fields.currency).toBe('foreign');
  });
  it('reference safeguards unchanged: an ambiguous character or a confusable sibling still makes the reference uncertain', () => {
    expect(read(headlineAnn({ ambiguous_characters: ['reference: O'] }), screen()).fields.uncertain).toBe(true);
    expect(read(headlineAnn(), screen({ extra: ['QAH3D5K7MZ'] })).fields).toMatchObject({ uncertain: true }); // 2/Z sibling printed beside it
  });
  it('the local engine cannot put the headline back as the principal: it equals the managed total, so it stays unknown', () => {
    const managed = read(headlineAnn(), screen()).fields;
    const merged = mergeRecovery(managed, { reference: 'QAH3D5K7M2', amountMinor: 300600 });
    expect(merged.amountMinor).toBeUndefined();
    expect(merged.totalMinor).toBe(300600);
    expect(merged.reasons).toContain('amount_inconsistent');
  });
});
