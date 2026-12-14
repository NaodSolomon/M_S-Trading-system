// MC-INTEGRATION-007C WO-186..192: the structured extractor on its own (no OCR, no Telegram, no Android).
// SYNTHETIC text only; the references follow the project's synthetic conventions, not genuine CBE/telebirr templates.
import { describe, expect, it } from 'vitest';
import { extractReceipt, layoutLines, textDocument, type DocLine, type ReceiptDocument } from '@mc/domain';

const lines = (...l: string[]) => l.join('\n');

describe('structured receipt extraction (007C)', () => {
  it('fee and total debit are kept apart from the principal; a clean receipt has no fallback reason', () => {
    const r = extractReceipt(lines('telebirr', 'Transaction Number: TBSYN5002', 'Transferred Amount: 3,000.00 ETB', 'Service Charge: 1.20 ETB', 'Total Amount Debited: 3,001.20 ETB', 'Status: Completed'));
    expect(r).toMatchObject({ provider: 'telebirr', reference: 'TBSYN5002', amountMinor: 300000, feeMinor: 120, totalMinor: 300120, status: 'completed' });
    expect(r.reasons).toEqual([]);
  });

  it('two different references are a conflict: nothing is chosen', () => {
    const r = extractReceipt(lines('CBE', 'Reference No: FT26SYN1001A', 'Transferred Amount: 3,300.00 ETB', 'Transaction Number: FT26SYN2002B'));
    expect(r.reference).toBeUndefined();
    expect(r.conflict).toBe(true);
    expect(r.reasons).toContain('reference_conflict');
  });

  it('the same reference read once with O for 0 is one reading, not a conflict', () => {
    const r = extractReceipt(lines('CBE', 'Reference No: FT26SYN1O01A', 'FT26SYN1001A'));
    expect(r.conflict).toBeUndefined();
    expect(r.reference).toBeDefined();
  });

  it('never substitutes characters inside a reference (O stays O)', () => {
    expect(extractReceipt(lines('telebirr', 'Transaction Number: TBSYNOK5015')).reference).toBe('TBSYNOK5015');
  });

  it('a principal larger than the total debit is inconsistent: no amount', () => {
    const r = extractReceipt(lines('CBE', 'Reference No: FT26SYN1001A', 'Transferred Amount: 3,300.00 ETB', 'Total Amount Debited: 3,000.00 ETB'));
    expect(r.amountMinor).toBeUndefined();
    expect(r.reasons).toContain('amount_inconsistent');
  });

  it('a balance is never the amount', () => {
    const r = extractReceipt(lines('CBE', 'Reference No: FT26SYN1001A', 'Balance: 10,000.00 ETB'));
    expect(r.amountMinor).toBeUndefined();
    expect(r.reasons).toContain('amount_missing');
  });

  it('disagreeing statuses give no status', () => {
    const r = extractReceipt(lines('telebirr', 'Transaction Number: TBSYN5002', 'Status: Completed', 'Transaction Failed'));
    expect(r.status).toBeUndefined();
    expect(r.reasons).toContain('status_conflict');
  });

  it('a labelled reference in an unsupported format is reported, not cut short or used', () => {
    const r = extractReceipt(lines('LAB BANK', 'Reference No: LB-2026-0001', 'Amount: 3,000.00 ETB'));
    expect(r.reference).toBeUndefined();
    expect(r.candidates).toContainEqual(expect.objectContaining({ raw: 'LB-2026-0001', outcome: 'unsupported_format', source: 'label' }));
    expect(r.reasons).toEqual(expect.arrayContaining(['reference_unsupported_format', 'provider_unknown']));
  });

  it('a reference inside an SMS sentence keeps its provenance', () => {
    const r = extractReceipt(lines('Dear Customer, you have transferred ETB 3,000.00 to QA-MERCHANT.', 'Your telebirr transaction reference is TBSYN5007 and the status is Completed.'));
    expect(r).toMatchObject({ provider: 'telebirr', reference: 'TBSYN5007', amountMinor: 300000, status: 'completed', direction: 'outgoing' });
    expect(r.candidates).toContainEqual(expect.objectContaining({ value: 'TBSYN5007', source: 'sentence' }));
  });

  it('direction comes only from explicit wording', () => {
    expect(extractReceipt('You have received ETB 3,000.00').direction).toBe('incoming');
    expect(extractReceipt('Amount: 3,000.00 ETB').direction).toBeUndefined();
  });

  it('layout: labels and values read column by column become one line per row when boxes are known', () => {
    const at = (text: string, x0: number, y0: number): DocLine => ({ text, page: 1, box: { x0, y0, x1: x0 + 200, y1: y0 + 20 } });
    // OCR order of a two-column screen: the labels first, then the values.
    const cols = [at('telebirr', 10, 10), at('Transaction Number', 10, 100), at('Transferred Amount', 10, 140), at('TBSYN5002', 400, 102), at('3,000.00 ETB', 400, 141)];
    const doc: ReceiptDocument = { engine: 'paddleocr', lines: cols };
    expect(layoutLines(doc)).toEqual(['telebirr', 'Transaction Number TBSYN5002', 'Transferred Amount 3,000.00 ETB']);
    expect(extractReceipt(doc)).toMatchObject({ reference: 'TBSYN5002', amountMinor: 300000 });
    // The same text without boxes keeps the column order, where the label is not followed by its value.
    expect(extractReceipt(textDocument(cols.map((l) => l.text).join('\n'))).reference).toBeUndefined();
  });
});
