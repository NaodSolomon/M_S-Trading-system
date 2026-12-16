// MC-LIVE-CORRECTIONS-019 WO-01: how an amount printed on a telebirr screen is read. Fictional values; no engine, key or network.
import { describe, expect, it } from 'vitest';
// @ts-expect-error untyped .mjs
import { amountToMinor, annotationToFields } from '../../services/receipt-processor/extraction.mjs';
import { TB_MD, tbAnn } from '../fixtures/mistral-012.ts';

describe('amountToMinor', () => {
  it('currency in parentheses, a leading sign (a debit mark), and the other printed forms all read the same number', () => {
    for (const s of ['3,000.00', '-3,000.00', '−3,000.00 ETB', '-3,000.00 (ETB)', '3,000.00 (ETB)', '(ETB) 3,000.00', 'ETB -3,000.00', '-3,000.00 (Birr)', '3,000.00 Birr', '3000', ' - 3,000.00  ( ETB ) ', '3,000.00 ብር'])
      expect(amountToMinor(s), s).toBe(300000);
    expect(amountToMinor('-1.20 (ETB)')).toBe(120);
  });
  it('anything that is not a plain amount is still refused: other currencies, unmatched brackets, accounting negatives, text, empty', () => {
    for (const s of ['3,000.00 (USD)', '(3,000.00)', '(3,000.00', '3,000.00 )', '3,0.00', 'three thousand', '', null, undefined, 3000]) expect(amountToMinor(s), String(s)).toBeNull();
  });
});

describe('a telebirr reading with amounts in that form', () => {
  const md = (p: string, f: string, t: string) => ['telebirr', 'Transaction Number: QAS7K2M9PL', 'Transaction Time: 15/12/2026 19:58:21', 'Paid to: SAMPLE MERCHANT (2519****8269)', `Transaction Amount: ${p}`, `Service Fee: ${f}`, `Total Paid Amount: ${t}`, 'Transaction Status: Completed'].join('\n');
  it('principal, fee and total debit stay distinct: the principal is the labelled amount, never the total', () => {
    const { fields } = annotationToFields(tbAnn({ principal_amount: '-3,000.00 (ETB)', service_fee: '-1.20 (ETB)', total_debit: '-3,001.20 (ETB)', currency: 'ETB' }), md('-3,000.00 (ETB)', '-1.20 (ETB)', '-3,001.20 (ETB)'));
    expect(fields).toMatchObject({ reference: 'QAS7K2M9PL', provider: 'telebirr', amountMinor: 300000, feeMinor: 120, totalMinor: 300120, status: 'completed' });
    expect(fields.reasons ?? []).not.toContain('amount_missing');
    expect(fields.uncertain).toBeUndefined();
    expect(fields.conflict).toBeUndefined();
  });
  it('an amount that the document does not print is not accepted, and a total below the principal is still refused', () => {
    const wrong = annotationToFields(tbAnn({ principal_amount: '-2,000.00 (ETB)', total_debit: null, service_fee: null, currency: 'ETB' }), md('-3,000.00 (ETB)', '-1.20 (ETB)', '-3,001.20 (ETB)'));
    expect(wrong.fields.amountMinor).toBeUndefined(); // the page prints 3,000.00: the model's 2,000.00 is not taken, nor replaced by the page's
    expect(wrong.fields.reasons).toContain('amount_missing');
    const low = annotationToFields(tbAnn({ principal_amount: '-3,000.00 (ETB)', total_debit: '-2,900.00 (ETB)', currency: 'ETB' }), md('-3,000.00 (ETB)', '-1.20 (ETB)', '-2,900.00 (ETB)'));
    expect(low.fields.amountMinor).toBeUndefined();
  });
  it('the unchanged fixture still reads as before', () => {
    expect(annotationToFields(tbAnn(), TB_MD).fields).toMatchObject({ reference: 'QAS7K2M9PL', amountMinor: 300000, totalMinor: 300120 });
  });
});

// MC-LIVE-CORRECTIONS-019B: the principal is the TRANSFERRED amount only; when that cannot be shown it is unknown (never derived).
describe('principal versus total (019B)', () => {
  const page = (...amounts: string[]) => ['Transaction Number: QAS7K2M9PL', 'Transaction Time: 15/12/2026 19:58:21', 'Paid to: SAMPLE MERCHANT (2519****8269)', ...amounts, 'Transaction Status: Completed'].join('\n');
  const read = (ann: Record<string, unknown>, text: string) => annotationToFields(tbAnn({ service_fee: null, total_debit: null, currency: 'ETB', ...ann }), text);
  it('a principal whose own label names a total, a fee, a debit or a balance is unknown', () => {
    for (const label of ['Total Paid Amount', 'Total', 'Amount debited incl. fee', 'Service Charge', 'Balance'])
      expect(read({ principal_amount: '3,006.00', principal_label: label }, page('Amount: 3,006.00')).fields.amountMinor, label).toBeUndefined();
    expect(read({ principal_amount: '3,000.00', principal_label: 'Amount' }, page('Amount: 3,000.00')).fields.amountMinor).toBe(300000);
  });
  it('the page labels that number as the total and prints no principal: unknown principal, the total kept as the total', () => {
    const r = read({ principal_amount: '3,006.00', principal_label: 'Amount', service_fee: '6.00' }, page('Service Charge: 6.00 (ETB)', 'Total Paid Amount: 3,006.00 (ETB)'));
    expect(r.fields).toMatchObject({ totalMinor: 300600, feeMinor: 600 });
    expect(r.fields.amountMinor).toBeUndefined();
    expect(r.notes).toContain('principal_is_printed_total');
  });
  it('principal equal to the total while a fee is printed is inconsistent; with no fee they may be equal', () => {
    expect(read({ principal_amount: '3,006.00', total_debit: '3,006.00', service_fee: '6.00' }, page('Amount: 3,006.00', 'Fee: 6.00', 'Total: 3,006.00')).fields.amountMinor).toBeUndefined();
    expect(read({ principal_amount: '3,000.00', total_debit: '3,000.00' }, page('Amount: 3,000.00', 'Total: 3,000.00')).fields).toMatchObject({ amountMinor: 300000, totalMinor: 300000 });
  });
  it('nothing is subtracted: a total-only receipt never yields a principal; amounts stay integer minor units', () => {
    const r = read({ principal_amount: null, total_debit: '-3,006.00 (ETB)', service_fee: '-6.00 (ETB)' }, page('Service Charge: -6.00 (ETB)', 'Total Paid Amount: -3,006.00 (ETB)'));
    expect(r.fields).toMatchObject({ totalMinor: 300600, feeMinor: 600, reasons: expect.arrayContaining(['amount_missing']) });
    expect(r.fields.amountMinor).toBeUndefined();
  });
});
