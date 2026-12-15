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

// 007D WO-007D-08: stand-ins that keep the STRUCTURE of the genuine development receipts (label order, a header row
// over a value row, OCR noise before labels, a screen whose labels OCR lost). Every name, number and reference is fictional.
describe('genuine-layout corrections (007D, fictional values)', () => {
  const CBE_PDF = lines(
    'Commercial Bank of Ethiopia', 'Customer Receipt', 'Status: COMPLETED', 'VAT Receipt No: FT26SYN1001A', 'VAT Registration No: 123456',
    'VAT Registration Date: 01/01/2020', 'Payment / Transaction Information', 'Payer: Test Payer', 'Account: 1****1234', 'Receiver: Test Receiver',
    'Account: 1****5678', 'Payment Type: A2A', 'Payment Date & Time: Dec 5, 2026, 9:41 AM', 'Reference No. (VAT Invoice No): FT26SYN1001A',
    'Reason / Type of service: A2A Transfer', 'Transferred Amount: 3000.00 ETB', 'Service Charge: 1.00 ETB', 'VAT (15% of service charge): 0.15 ETB',
    'Total amount debited from customers account: 3001.15 ETB',
  );
  const TELEBIRR_INVOICE_OCR = lines(
    '. a Ethio telecom Share', 'TIN No. 0000000000', 'VAT Reg. No. 000000', 'VAT Reg. Date 01/01/2015', 'xx /telebirr Transaction information',
    'a1.A A1/Payer Name Test Payer', '1.A xx/Payer telebirr no. 2519****1234', '11xx/Credited Party name Test Merchant', '11xx/Credited party account no 2519****5678',
    'x&A/transaction status Completed', '?x&A xx/ Invoice details', '?x&x ®AA/Invoice No. ?x&? ¢9/Payment date ?AAxA® 9AA?/Settled Amount',
    'QAS7K2M9PL 21-11-2026 12:30:45 3000 Birr', 'xx/Service fee 0.87 Birr', 'xx/Service fee VAT 0.13 Birr', 'x/ Total Paid Amount 3001 Birr',
  );
  const TELEBIRR_SCREEN_VALUES_ONLY = lines('Transaction Details', 'Transfer Money', '-3000.00 ETB', '2026/11/21 12:30:45', 'QAS7K2M9PL', 'Send Money', 'Test Merchant', '-3000.00 ETB', 'Completed', '-0.87ETB');

  it('CBE PDF: the payment date, not the VAT registration date printed above it; principal apart from fees and total', () => {
    const r = extractReceipt(CBE_PDF);
    expect(r).toMatchObject({ provider: 'cbe', reference: 'FT26SYN1001A', amountMinor: 300000, totalMinor: 300115, occurredAt: 'Dec 5, 2026, 9:41 AM', status: 'completed', payerSuffix: '1234', receiverSuffix: '5678' });
    expect(r.reasons).toEqual([]);
    expect(r.candidates.filter((c) => c.source === 'label').map((c) => c.label)).toEqual(['Receipt No:', 'Invoice No):']);
  });

  it('telebirr invoice table: Invoice No. is the reference, Settled Amount the principal, Payment date the date', () => {
    const r = extractReceipt(TELEBIRR_INVOICE_OCR);
    expect(r).toMatchObject({ provider: 'telebirr', reference: 'QAS7K2M9PL', amountMinor: 300000, totalMinor: 300100, occurredAt: '21-11-2026 12:30:45', status: 'completed' });
    expect(r.reasons).toEqual([]);
  });

  it('a screen whose labels OCR lost: date found, but no reference, provider or amount is guessed from bare values', () => {
    const r = extractReceipt(TELEBIRR_SCREEN_VALUES_ONLY);
    expect(r.occurredAt).toBe('2026/11/21 12:30:45');
    expect(r.reference).toBeUndefined(); // an unlabelled token is never taken as the reference
    expect(r.provider).toBeUndefined(); // no visible provider evidence: not inferred from the reference shape
    expect(r.amountMinor).toBeUndefined();
    expect(r.reasons).toEqual(expect.arrayContaining(['no_reference', 'provider_unknown', 'amount_conflict']));
  });

  it('only registration dates: no payment date', () => {
    expect(extractReceipt(lines('telebirr', 'VAT Reg. Date 01/01/2015', 'VAT Registration Date: 02/02/2016', 'Transaction Number: TBSYN5002')).occurredAt).toBeUndefined();
  });

  it('two different payment-labelled dates: none, never a guess', () => {
    expect(extractReceipt(lines('telebirr', 'Payment date: 21-11-2026 12:30:45', 'Transaction time: 22-11-2026 08:00:00')).occurredAt).toBeUndefined();
  });

  it('header rows: an ambiguous value row yields nothing for that column', () => {
    const r = extractReceipt(lines('telebirr', 'Invoice No. Payment date Settled Amount', 'QAS7K2M9PL QAS7K2M9PX 21-11-2026 12:30:45 3000 Birr 10 Birr'));
    expect(r.reference).toBeUndefined();
    expect(r.amountMinor).toBeUndefined();
    expect(r.occurredAt).toBe('21-11-2026 12:30:45');
  });

  it('header rows: several amount columns map left to right; a total column is never the principal', () => {
    const r = extractReceipt(lines('telebirr', 'Invoice No. Settled Amount Total Paid Amount', 'QAS7K2M9PL 3000 Birr 3001 Birr'));
    expect(r).toMatchObject({ reference: 'QAS7K2M9PL', amountMinor: 300000, totalMinor: 300100 });
  });
});
