// MC-LIVE-CORRECTIONS-019C WO-03: the shared amount corrections of 019 and 019B (currency in brackets, a principal is never a total, a
// missing provider starts no second reading, a local amount only for the same reference) behave for CBE as they do for telebirr, and the
// independent structured JSON path is untouched. FICTIONAL values (the charges below are not CBE's actual fees); engines mocked.
import { describe, expect, it, vi } from 'vitest';
import { receiptEvidenceReasons } from '../../packages/domain/src/index.ts';
// @ts-expect-error untyped .mjs
import { annotationToFields, markdownText } from '../../services/receipt-processor/extraction.mjs';
// @ts-expect-error untyped .mjs
import { createRoutedReader, mergeRecovery } from '../../services/receipt-processor/routed.mjs';
import { enrichReceipt, fromTransactionDetail } from '../../services/receipt-processor/cbe-receipt.mjs';
import { CBE_MD, cbeAnn, type Ann } from '../fixtures/mistral-012.ts';
import { transactionDetail } from '../fixtures/cbe-enrichment.ts';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 3, 0, 0, 0, 6, 0]);
/** A fictional CBE receipt page: every amount on its own labelled line. */
const page = (o: { principal?: string; fee?: string; vat?: string; other?: string; total?: string; balance?: string; ref?: string } = {}) =>
  ['## Commercial Bank of Ethiopia', '| Payer | KEBEDE BEKELE |', '| Receiver | SAMPLE MERCHANT TRADING |', '| Account | 1****2065 |', '| Payment Date & Time | 11/12/2026, 11:58:12 AM |', `| Reference No. (VAT Invoice No) | ${o.ref ?? 'FT26SYN0001A'} |`, '| Transfer Status | Completed |',
    ...(o.principal ? [`| Transferred Amount | ${o.principal} |`] : []), ...(o.fee ? [`| Commission or Service Charge | ${o.fee} |`] : []), ...(o.vat ? [`| 15% VAT on Commission | ${o.vat} |`] : []), ...(o.other ? [`| Other Charge | ${o.other} |`] : []),
    ...(o.total ? [`| Total amount debited from customers account | ${o.total} |`] : []), ...(o.balance ? [`| Current Balance | ${o.balance} |`] : [])].join('\n');
const read = (ann: Ann, md: string) => annotationToFields(cbeAnn({ fee: null, ...ann }), markdownText([{ markdown: md }]));

describe('customer CBE receipt (screenshot, scanned or native PDF): principal, charges, total, balance', () => {
  it('3,000.00 transferred, 1.00 + 0.15 + 0.05 charges, 3,001.20 debited: amountMinor 300000, totalMinor 300120; the debit is not the principal', () => {
    const md = page({ principal: '3,000.00 ETB', fee: '1.00 ETB', vat: '0.15 ETB', other: '0.05 ETB', total: '3,001.20 ETB', balance: '12,345.67 ETB' });
    const { fields } = read({ principal_amount: '3,000.00 ETB', service_fee: '1.00 ETB', vat: '0.15 ETB', levy: '0.05 ETB', total_debit: '3,001.20 ETB' }, md);
    expect(fields).toMatchObject({ provider: 'cbe', reference: 'FT26SYN0001A', amountMinor: 300000, feeMinor: 100, totalMinor: 300120 });
    expect(fields.uncertain).toBeUndefined();
    expect(fields.conflict).toBeUndefined();
  });
  it('the same in the bracket form and with a debit sign (019)', () => {
    const md = page({ principal: '-3,000.00 (ETB)', fee: '-1.00 (ETB)', total: '-3,001.20 (ETB)' });
    expect(read({ principal_amount: '-3,000.00 (ETB)', service_fee: '-1.00 (ETB)', total_debit: '-3,001.20 (ETB)' }, md).fields).toMatchObject({ amountMinor: 300000, feeMinor: 100, totalMinor: 300120 });
  });
  it('an account balance is never the principal, fee or total (019B): nothing is taken from it', () => {
    const md = page({ principal: '3,000.00 ETB', balance: '12,345.67 ETB' });
    const { fields } = read({ principal_amount: '12,345.67 ETB', principal_label: 'Current Balance', total_debit: '12,345.67 ETB' }, md);
    expect(fields.amountMinor).toBeUndefined();
    expect(fields.totalMinor).toBeUndefined();
  });
  it('total-only receipt: the principal stays unknown, the total is kept as the total, nothing is subtracted (019B)', () => {
    const md = page({ fee: '1.00 ETB', total: '3,001.20 ETB' });
    const { fields } = read({ principal_amount: '3,001.20 ETB', principal_label: 'Total amount debited from customers account', total_debit: null, service_fee: '1.00 ETB' }, md);
    expect(fields.amountMinor).toBeUndefined();
    expect(fields.totalMinor).toBe(300120);
    expect(fields.reasons).toContain('amount_inconsistent');
  });
  it('a model that names the printed total as the principal while a fee is printed: principal unknown', () => {
    const md = page({ fee: '1.00 ETB', total: '3,001.20 ETB' });
    expect(read({ principal_amount: '3,001.20 ETB', principal_label: 'Transferred Amount', total_debit: '3,001.20 ETB', service_fee: '1.00 ETB' }, md).fields.amountMinor).toBeUndefined();
  });
  it('a principal that the model reports but the page does not print is refused; a foreign currency withholds every amount', () => {
    expect(read({ principal_amount: '2,900.00 ETB' }, page({ principal: '3,000.00 ETB' })).fields.amountMinor).toBeUndefined();
    const usd = read({ principal_amount: '3,000.00 USD', currency: 'USD' }, page({ principal: '3,000.00 USD' }));
    expect(usd.fields).toMatchObject({ reference: 'FT26SYN0001A', currency: 'foreign' });
    expect(usd.fields.amountMinor).toBeUndefined();
  });
  it('the CBE FT reference is the reference; the receipt number and the invoice id are not (unchanged)', () => {
    const { fields } = annotationToFields(cbeAnn({ reference: 'RC26SYN00042' }), markdownText([{ markdown: CBE_MD }]));
    expect(fields.reference).toBe('FT26SYN0001A');
  });
});

describe('what the Worker does with a customer receipt reading (unchanged): evidence can only contradict', () => {
  it('a different explicit principal is a hard mismatch; the total may exceed the fee by 0..100 ETB inclusive only', () => {
    expect(receiptEvidenceReasons(300000, { amountMinor: 290000 })).toEqual(['receipt_principal_mismatch']);
    expect(receiptEvidenceReasons(300000, { amountMinor: 300000, totalMinor: 300120 })).toEqual([]);
    expect(receiptEvidenceReasons(300000, { totalMinor: 310000 })).toEqual([]);
    expect(receiptEvidenceReasons(300000, { totalMinor: 310001 })).toEqual(['receipt_total_out_of_tolerance']);
    expect(receiptEvidenceReasons(300000, { totalMinor: 299999 })).toEqual(['receipt_total_out_of_tolerance']);
    expect(receiptEvidenceReasons(300000, { totalMinor: 300120 })).toEqual([]); // total only, principal unknown: not a contradiction
    expect(receiptEvidenceReasons(300000, null)).toEqual([]);
  });
});

describe('CBE reference confidence and the second reading', () => {
  const full = { provider: 'cbe', reference: 'FT26SYN0001A', amountMinor: 300000, status: 'completed', occurredAt: '11/12/2026 11:58', currency: 'ETB' };
  const reader = (managedFields: Record<string, unknown>, localFields: Record<string, unknown>) => {
    const local = { read: vi.fn(async () => ({ ok: true, fields: localFields })), close: async () => {} };
    const managed = { read: vi.fn(async () => ({ ok: true, fields: managedFields, attempts: 1 })), health: () => ({}), cacheTag: 't' };
    return { r: createRoutedReader({ local, managed }), local };
  };
  it('a complete CBE reading finishes without the local engine, and a missing provider alone starts none (019B)', async () => {
    const a = reader(full, {});
    expect((await a.r.read(PNG)).fields).toMatchObject({ reference: 'FT26SYN0001A', amountMinor: 300000 });
    expect(a.local.read).not.toHaveBeenCalled();
    const noProvider = Object.fromEntries(Object.entries(full).filter(([k]) => k !== 'provider'));
    const b = reader({ ...noProvider, reasons: ['provider_unknown'] }, {});
    expect((await b.r.read(PNG)).fields.reference).toBe('FT26SYN0001A');
    expect(b.local.read).not.toHaveBeenCalled();
  });
  it('an uncertain reference is still checked by the local engine; a different local reading is a conflict, never a choice', async () => {
    const unsure = { ...full, uncertain: true, reasons: ['reference_uncertain'] };
    const a = reader(unsure, { reference: 'FT26SYN0001A' });
    expect((await a.r.read(PNG)).fields.uncertain).toBeUndefined(); // two engines, the same string
    const b = reader(unsure, { reference: 'FT26SYN0001B', amountMinor: 300000 });
    const out = await b.r.read(PNG);
    expect(out.fields).toMatchObject({ conflict: true });
    expect(out.fields.reference).toBeUndefined();
    expect(b.local.read).toHaveBeenCalledTimes(1);
  });
  it('a local amount is not taken from a reading of another reference, or when it is the managed total', () => {
    expect(mergeRecovery({ reference: 'FT26SYN0001A' }, { reference: 'FT26SYN0001B', amountMinor: 300000 }).amountMinor).toBeUndefined();
    expect(mergeRecovery({ reference: 'FT26SYN0001A', totalMinor: 300120 }, { reference: 'FT26SYN0001A', amountMinor: 300120 }).amountMinor).toBeUndefined();
    expect(mergeRecovery({ reference: 'FT26SYN0001A' }, { reference: 'FT26SYN0001A', amountMinor: 300000 }).amountMinor).toBe(300000);
  });
});

describe('official CBE receipt (merchant side) and the structured JSON are independent of the above', () => {
  it('JSON mapping: amountCredited is the principal, amountDebited the total, creditAccountNo the account, id the FT reference; charges are not the principal', () => {
    expect(fromTransactionDetail(transactionDetail())).toMatchObject({ provider: 'cbe', reference: 'FT26SYN0001A', amountMinor: 300000, totalMinor: 300120, currency: 'ETB', receiverSuffix: '2065', status: 'completed' });
    // A total taken for the principal contradicts the receipt's own debit amount: a conflict, never a credit.
    expect(fromTransactionDetail(transactionDetail({ amountCredited: '3,001.20', amountCreditedWithCurrency: 'ETB 3,001.20' }))).toMatchObject({ conflict: true });
  });
  it('the JSON is final: a contradicting JSON never falls back to a page; a read JSON never calls the OCR reader', async () => {
    const reader = { read: vi.fn(), close: async () => {} };
    const page = vi.fn(async () => ({ ok: true as const, kind: 'html' as const, body: Buffer.from('<html></html>') }));
    const ok = await enrichReceipt('https://mbreciept.cbe.com.et/v2-SYNTHETICTOKEN0001', { reader, retrieve: page, detail: async () => ({ ok: true, data: transactionDetail() }) });
    expect(ok).toMatchObject({ ok: true, source: 'json', route: 'deterministic' });
    expect(reader.read).not.toHaveBeenCalled();
    expect(page).not.toHaveBeenCalled();
  });
});
