// MC-LIVE-CORRECTIONS-020 / 020B WO-02: the genuine telebirr transfer-success screen. 019C read its unlabelled headline as the principal
// (300600). 020 made it the total. 020B (D-125) derives the principal on THIS layout only: total - service fee, when that fee is the only
// charge printed. Every value below is FICTIONAL; no genuine receipt or identifier is used.
import { describe, expect, it } from 'vitest';
import { receiptEvidenceReasons } from '../../packages/domain/src/index.ts';
// @ts-expect-error untyped .mjs
import { annotationToFields, markdownText } from '../../services/receipt-processor/extraction.mjs';
// @ts-expect-error untyped .mjs
import { mergeRecovery } from '../../services/receipt-processor/routed.mjs';
import { CBE_MD, cbeAnn, type Ann } from '../fixtures/mistral-012.ts';
import { headlineAnn, screen } from '../fixtures/telebirr-020.ts';

const read = (ann: Ann, md: string) => annotationToFields(ann, markdownText([{ markdown: md }]));
const noPrincipal = (f: { amountMinor?: number }) => expect(f.amountMinor).toBeUndefined();

describe('MC-LIVE-CORRECTIONS-020B: telebirr transfer-success layout, principal = total - fee', () => {
  it('3,006.00 debit, 6.00 fee: totalMinor 300600, feeMinor 600, derived amountMinor 300000 (019C: 300600 as principal)', () => {
    const { fields, notes } = read(headlineAnn(), screen());
    expect(fields).toMatchObject({ reference: 'QAH3D5K7M2', amountMinor: 300000, totalMinor: 300600, feeMinor: 600, status: 'successful', currency: 'ETB' });
    expect(fields.uncertain).toBeUndefined();
    expect(fields.conflict).toBeUndefined();
    expect(fields.provider).toBeUndefined(); // graphical branding is not naming text: never assumed telebirr
    expect(fields.reasons).toEqual(['provider_unknown']);
    expect(notes).toEqual(expect.arrayContaining(['headline_debit_is_total', 'principal_derived_total_minus_fee']));
    expect(receiptEvidenceReasons(300000, fields)).toEqual([]);
    expect(receiptEvidenceReasons(300000, { amountMinor: 300600 })).toEqual(['receipt_principal_mismatch']); // what 019C produced
  });
  it('other amounts and fees, negative and bracketed forms, U+2212 minus: exact integer arithmetic, nothing hard-coded', () => {
    expect(read(headlineAnn({ principal_amount: '-5,012.50 (ETB)', service_fee: '-12.50 ETB' }), screen({ headline: '-5,012.50 (ETB)', fee: '-12.50 ETB' })).fields).toMatchObject({ amountMinor: 500000, totalMinor: 501250, feeMinor: 1250 });
    expect(read(headlineAnn({ principal_amount: '−3,002.37 ETB', service_fee: '−2.37 (ETB)' }), screen({ headline: '−3,002.37 ETB', fee: '−2.37 (ETB)' })).fields).toMatchObject({ amountMinor: 300000, totalMinor: 300237, feeMinor: 237 });
    expect(read(headlineAnn({ principal_amount: '-10,010.00 (ETB)', service_fee: '-10.00 ETB' }), screen({ headline: '-10,010.00 (ETB)', fee: '-10.00 ETB' })).fields).toMatchObject({ amountMinor: 1000000, totalMinor: 1001000 });
  });
  it('zero fee printed: principal = total; no fee field (zero is not a fee)', () => {
    const f = read(headlineAnn({ principal_amount: '-3,000.00 (ETB)', service_fee: '0.00 ETB' }), screen({ headline: '-3,000.00 (ETB)', fee: '0.00 ETB' })).fields;
    expect(f).toMatchObject({ amountMinor: 300000, totalMinor: 300000 });
    expect(f.feeMinor).toBeUndefined();
  });
  it('a derived principal that is not the price is a contradiction (never adjusted)', () => {
    const f = read(headlineAnn({ principal_amount: '-2,006.00 (ETB)' }), screen({ headline: '-2,006.00 (ETB)' })).fields;
    expect(f).toMatchObject({ amountMinor: 200000, totalMinor: 200600 });
    expect(receiptEvidenceReasons(300000, f)).toEqual(['receipt_principal_mismatch']);
  });
  it('a fee that includes VAT, with the VAT also printed: subtracted once (no double count)', () => {
    const md = screen({ feeLabel: 'Service Fee (incl. VAT)', extra: ['VAT: -0.78 ETB'] });
    const f = read(headlineAnn({ vat: '-0.78 ETB' }), md).fields;
    expect(f).toMatchObject({ amountMinor: 300000, totalMinor: 300600, feeMinor: 600 });
  });
  it('more than one itemised charge (VAT not stated as included, a levy, other charges): principal withheld, total kept', () => {
    for (const [ann, md] of [
      [headlineAnn({ vat: '-0.90 ETB' }), screen({ extra: ['VAT: -0.90 ETB'] })],
      [headlineAnn({ levy: '-1.00 ETB' }), screen({ extra: ['Disaster Risk Levy: -1.00 ETB'] })],
      [headlineAnn({ other_charges: [{ label: 'Stamp duty', amount: '-1.00 ETB' }] }), screen()],
    ] as const) {
      const { fields, notes } = read(ann, md);
      noPrincipal(fields);
      expect(fields.totalMinor).toBe(300600);
      expect(notes).toContain('principal_not_derived_other_charges');
      expect(receiptEvidenceReasons(300000, fields)).toEqual([]); // nothing blocks the claim; the merchant credit decides
    }
  });
  it('missing or disagreeing fee readings: nothing derived, nothing classified', () => {
    for (const [ann, md] of [
      [headlineAnn({ service_fee: null }), screen({ fee: null })], // no fee line: not the layout
      [headlineAnn({ service_fee: null }), screen()], // the model did not read the fee: two readings do not agree
      [headlineAnn({ service_fee: '-5.00 ETB' }), screen()], // the model read another fee than the page prints
      [headlineAnn(), screen({ fee: 'see details' })], // the fee line has no amount
    ] as const) {
      const f = read(ann, md).fields;
      noPrincipal(f);
      expect(f.totalMinor).toBeUndefined();
      expect(f.reasons).toContain('amount_missing');
      expect(f.reference).toBe('QAH3D5K7M2'); // the claim can still be made from the reference
    }
  });
  it('a fee not below the headline: nothing derived', () => {
    const f = read(headlineAnn({ principal_amount: '-6.00 (ETB)' }), screen({ headline: '-6.00 (ETB)' })).fields;
    noPrincipal(f);
  });
  it('an ambiguous headline (no debit sign, or the model invents a label) is not reinterpreted as a principal', () => {
    const unsigned = read(headlineAnn({ principal_amount: '3,006.00 ETB' }), screen({ headline: '3,006.00 ETB' })).fields;
    noPrincipal(unsigned);
    expect(unsigned.totalMinor).toBeUndefined();
    expect(read(headlineAnn({ principal_label: 'Amount' }), screen()).fields).toMatchObject({ amountMinor: 300000, totalMinor: 300600 }); // "Amount" is not printed: still the headline
    expect(read(headlineAnn({ principal_label: 'Transfer Money' }), screen()).fields).toMatchObject({ amountMinor: 300000 }); // printed, but the type, not a principal label
  });
  it('an explicitly labelled principal is used as printed, never replaced by a derived value, and a wrong one contradicts', () => {
    const md = (p: string) => ['Transaction Type: Transfer Money', 'Transaction Number: QAH3D5K7M2', `Transaction Amount: ${p}`, 'Service Fee: -6.00 (ETB)', 'Total Paid Amount: -3,006.00 (ETB)', 'Transaction Status: Completed'].join('\n');
    const ok = read(headlineAnn({ principal_amount: '-3,000.00 (ETB)', principal_label: 'Transaction Amount', service_fee: '-6.00 (ETB)', total_debit: '-3,006.00 (ETB)' }), md('-3,000.00 (ETB)')).fields;
    expect(ok).toMatchObject({ amountMinor: 300000, feeMinor: 600, totalMinor: 300600 });
    const wrong = read(headlineAnn({ principal_amount: '-3,004.00 (ETB)', principal_label: 'Transaction Amount', service_fee: '-6.00 (ETB)', total_debit: '-3,006.00 (ETB)' }), md('-3,004.00 (ETB)')).fields;
    expect(wrong.amountMinor).toBe(300400); // printed amounts disagree (3,004 + 6 is not 3,006): the printed principal stays and contradicts
    expect(receiptEvidenceReasons(300000, wrong)).toEqual(['receipt_principal_mismatch']);
  });
  it('an explicitly labelled total on the layout, with no principal printed: principal derived from that total', () => {
    const f = read(headlineAnn({ total_debit: '-3,006.00 (ETB)' }), screen({ extra: ['Total Paid Amount: -3,006.00 (ETB)'] })).fields;
    expect(f).toMatchObject({ amountMinor: 300000, totalMinor: 300600 });
  });
  it('unrelated layouts: an unlabelled debit with a fee is NOT the total and nothing is subtracted (another transaction type, no transaction number, a CBE page)', () => {
    for (const md of [
      screen({ type: 'Buy Airtime' }),
      screen().replace('Transaction Number: QAH3D5K7M2', 'Receipt: QAH3D5K7M2'),
      `Commercial Bank of Ethiopia\n${screen()}`,
    ]) {
      const { fields, notes } = read(headlineAnn(), md);
      noPrincipal(fields);
      expect(fields.totalMinor).toBeUndefined();
      expect(notes).toContain('principal_unlabelled');
    }
  });
  it('a foreign currency: nothing derived and every amount withheld downstream', () => {
    const f = read(headlineAnn({ principal_amount: '-3,006.00 USD', service_fee: '-6.00 USD', currency: 'USD' }), screen({ headline: '-3,006.00 USD', fee: '-6.00 USD' })).fields;
    expect(f.currency).toBe('foreign');
    noPrincipal(f);
  });
  it('an account balance is never the headline total', () => {
    const f = read(headlineAnn(), screen({ extra: ['Balance: 3,006.00 ETB'] })).fields;
    noPrincipal(f);
    expect(f.totalMinor).toBeUndefined();
  });
  it('reference safeguards unchanged: an ambiguous character or a confusable sibling still makes the reference uncertain', () => {
    expect(read(headlineAnn({ ambiguous_characters: ['reference: O'] }), screen()).fields.uncertain).toBe(true);
    expect(read(headlineAnn(), screen({ extra: ['QAH3D5K7MZ'] })).fields).toMatchObject({ uncertain: true });
  });
  it('a local reading can never replace the derived principal: a disagreement withholds it and is flagged, never resolved by preference', () => {
    const managed = read(headlineAnn(), screen()).fields;
    const merged = mergeRecovery(managed, { reference: 'QAH3D5K7M2', amountMinor: 300600 });
    expect(merged.amountMinor).toBeUndefined();
    expect(merged.totalMinor).toBe(300600);
    expect(merged.reasons).toContain('amount_conflict');
    expect(mergeRecovery(managed, { reference: 'QAH3D5K7M2', amountMinor: 300000 })).toMatchObject({ amountMinor: 300000 }); // agreement keeps it
  });
  it('CBE customer receipts keep their explicit fields: no telebirr subtraction, no headline rule', () => {
    const f = read(cbeAnn(), CBE_MD).fields;
    expect(f).toMatchObject({ provider: 'cbe', reference: 'FT26SYN0001A', amountMinor: 300000, totalMinor: 300575, feeMinor: 500 });
    const noLabel = read(cbeAnn({ principal_amount: '3,005.75 ETB', principal_label: null, total_debit: null }), CBE_MD).fields;
    expect(noLabel.amountMinor).not.toBe(300575 - 500); // never total - fee on a CBE page
  });
});
