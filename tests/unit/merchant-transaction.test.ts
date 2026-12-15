// MC-CBE-ENRICHMENT-008: receipt-link recognition, deterministic CBE receipt-text extraction and SMS/receipt
// cross-validation (pure domain rules). Sanitized fictional fixtures only.
import { describe, expect, it } from 'vitest';
import { cbeReceiptUrl, crossValidate, extractCbeReceiptText, isCbeReceiptUrl, parseMerchantSms, type CbeReceiptFacts } from '@mc/domain';
import { FT, MERCHANT_SUFFIX, RECEIPT_NO, cbeSms, receiptLink, receiptRows, type ReceiptOpts } from '../fixtures/cbe-enrichment.ts';

const text = (o: ReceiptOpts = {}) => ['Commercial Bank of Ethiopia', ...receiptRows(o).map(([k, v]) => `${k} ${v}`)].join('\n');
// 2026-12-11T08:59:30Z is 11:59:30 on 11 December in Addis Ababa.
const RECEIVED = '2026-12-11T08:59:30.000Z';
const validate = (r: CbeReceiptFacts, sms = cbeSms(), suffix: string | null = MERCHANT_SUFFIX, received = RECEIVED) => crossValidate(parseMerchantSms(sms, 'cbe'), received, r, suffix);

describe('official receipt link in a merchant SMS', () => {
  it('finds exactly the receipt link; the feedback link and its trailing words are ignored', () => {
    expect(cbeReceiptUrl(cbeSms())).toBe(receiptLink());
    expect(cbeReceiptUrl(cbeSms({ link: false }))).toBeNull();
    expect(cbeReceiptUrl(`... with CBE. ${receiptLink()}. for feedback: ${receiptLink('feedbackform1')}`)).toBe(receiptLink());
    expect(cbeReceiptUrl(`Thanks for Banking with CBE. for feedback: https://mbreciept.cbe.com.et/abcdefgh123`)).toBeNull(); // a link after "feedback" is never the receipt
  });
  it('two different receipt links are ambiguous; the same link twice is one', () => {
    expect(cbeReceiptUrl(`${receiptLink('v2-AAAAAAAAAA')} ${receiptLink('v2-BBBBBBBBBB')}`)).toBeNull();
    expect(cbeReceiptUrl(`${receiptLink()} ${receiptLink()}`)).toBe(receiptLink());
  });
  it.each([
    ['http://mbreciept.cbe.com.et/v2-SYNTHETICTOKEN0001', 'plain http'],
    ['https://mbreciept.cbe.com.et.attacker.example/v2-SYNTHETICTOKEN0001', 'look-alike host'],
    ['https://apps.cbe.com.et/v2-SYNTHETICTOKEN0001', 'another CBE host (redirect targets only)'],
    ['https://mbreciept.cbe.com.et:8443/v2-SYNTHETICTOKEN0001', 'explicit port'],
    ['https://user@mbreciept.cbe.com.et/v2-SYNTHETICTOKEN0001', 'credentials'],
    ['https://mbreciept.cbe.com.et/v2-SYNTHETICTOKEN0001?next=http://10.0.0.1', 'query'],
    ['https://mbreciept.cbe.com.et/v2-SYNTHETICTOKEN0001#x', 'fragment'],
    ['https://mbreciept.cbe.com.et/a/b', 'nested path'],
    ['https://MBRECIEPT.cbe.com.et/v2-SYNTHETICTOKEN0001', 'rewritten by the URL parser'],
    ['https://mbreciept.cbe.com.et/feedback-form', 'feedback path'],
    ['https://mbreciept.cbe.com.et/short', 'token too short'],
  ])('refuses %s (%s)', (url) => expect(isCbeReceiptUrl(url)).toBe(false));
  it('the opaque link token is never read as a transaction reference by the SMS extraction', () => {
    const sms = parseMerchantSms(cbeSms({ token: 'FT26URLTOKEN' }), 'cbe');
    expect(sms.reference).toBeNull();
    expect(sms).toMatchObject({ amountMinor: 315000, payerName: 'KEBEDE BEKELE', payerSuffix: '4321', receiverSuffix: MERCHANT_SUFFIX, direction: 'incoming' });
  });
});

describe('deterministic receipt text extraction', () => {
  it('reads every field; receipt number and FT reference are kept apart; balance and fees are not the amount', () => {
    expect(extractCbeReceiptText(text())).toEqual({
      provider: 'cbe',
      reference: FT,
      receiptId: RECEIPT_NO,
      amountMinor: 315000,
      currency: 'ETB',
      occurredAt: '11/12/2026, 11:58:12 AM',
      payerName: 'KEBEDE BEKELE',
      payerSuffix: '4321',
      receiverSuffix: MERCHANT_SUFFIX,
      recipientName: 'SAMPLE MERCHANT TRADING',
      status: 'completed',
      feeMinor: 500,
      vatMinor: 75,
      totalMinor: 315575,
    });
  });
  it('a missing reference stays missing: the receipt number is never promoted to it', () => {
    const r = extractCbeReceiptText(text({ reference: null }));
    expect(r.reference).toBeUndefined();
    expect(r.receiptId).toBe(RECEIPT_NO);
  });
  it('two different FT references are a conflict, not a choice', () => {
    const r = extractCbeReceiptText(text({ extraReference: 'FT26SYN0002B' }));
    expect(r).toMatchObject({ conflict: true });
    expect(r.reference).toBeUndefined();
  });
  it('a reference inside a link is never read', () => {
    expect(extractCbeReceiptText(`${text({ reference: null })}\nhttps://apps.cbe.com.et:100/?id=FT26LINKREF112345678`).reference).toBeUndefined();
  });
  it('missing payer name and timestamp stay unresolved', () => {
    const r = extractCbeReceiptText(text({ payer: null, date: null }));
    expect(r.payerName).toBeUndefined();
    expect(r.occurredAt).toBeUndefined();
    expect(r.amountMinor).toBe(315000);
  });
  it('the account balance is never the amount, even when it is the only number with a currency', () => {
    expect(extractCbeReceiptText('Commercial Bank of Ethiopia\nCurrent Balance 12,345.67 ETB').amountMinor).toBeUndefined();
  });
});

describe('cross-validation of the official receipt against the merchant SMS', () => {
  const receipt = (o: ReceiptOpts = {}) => extractCbeReceiptText(text(o));

  it('agreeing evidence for the merchant account is corroborated, with field provenance', () => {
    const v = validate(receipt());
    expect(v.verification).toBe('corroborated');
    expect(v.fields).toMatchObject({ reference: FT, receiptId: RECEIPT_NO, amountMinor: 315000, currency: 'ETB', payerName: 'KEBEDE BEKELE', payerSuffix: '4321', receiverSuffix: MERCHANT_SUFFIX, transactionAt: '2026-12-11T08:58:12.000Z', status: 'completed', feeMinor: 500, vatMinor: 75, totalMinor: 315575 });
    expect(v.provenance).toMatchObject({ amountMinor: 'sms+receipt', payerName: 'sms+receipt', receiverSuffix: 'sms+receipt', reference: 'receipt', receiptId: 'receipt', transactionAt: 'receipt' });
    expect(v.reasons).toEqual([]);
  });
  it('a different amount is a conflict', () => {
    expect(validate(receipt({ amount: '3,000.00', total: '3,005.75' }))).toMatchObject({ verification: 'conflict', reasons: expect.arrayContaining(['amountMinor_differs']) });
  });
  it('a conflicting receiving account is a conflict and the account is not recorded', () => {
    const v = validate(receipt({ receiverAccount: '1****9999' }));
    expect(v.verification).toBe('conflict');
    expect(v.reasons).toContain('receiverSuffix_differs');
    expect(v.fields.receiverSuffix).toBeNull();
  });
  it('a different payer name or payer account is a conflict', () => {
    expect(validate(receipt({ payer: 'ALMAZ TADESSE' })).reasons).toContain('payerName_differs');
    expect(validate(receipt({ payerAccount: '1****1111' })).reasons).toContain('payerSuffix_differs');
  });
  it('consistent evidence for a personal (non-merchant) account is ineligible, never commercial', () => {
    const v = validate(receipt({ receiverAccount: '1****7777' }), cbeSms({ receiver: '7777' }));
    expect(v).toMatchObject({ verification: 'ineligible', reasons: ['not_merchant_account'] });
  });
  it('no configured merchant account: incomplete', () => {
    expect(validate(receipt(), cbeSms(), null).reasons).toContain('merchant_account_not_configured');
  });
  it('a missing transaction reference leaves the transaction incomplete (no reference is invented)', () => {
    const v = validate(receipt({ reference: null }));
    expect(v).toMatchObject({ verification: 'incomplete' });
    expect(v.reasons).toContain('reference_missing');
    expect(v.fields.reference).toBeNull();
  });
  it('an uncertain or non-FT reference is not recorded', () => {
    expect(validate({ ...receipt(), uncertain: true })).toMatchObject({ verification: 'incomplete', fields: { reference: null } });
    expect(validate({ ...receipt(), reference: 'AB1234567' }).reasons).toContain('reference_unsupported_format');
  });
  it('a failed or reversed receipt is a conflict; a receipt that prints no status is noted, and still needs the SMS to agree on everything else (D-104)', () => {
    expect(validate(receipt({ status: 'Failed' }))).toMatchObject({ verification: 'conflict', reasons: expect.arrayContaining(['receipt_status_failed']) });
    expect(validate(receipt({ status: 'Reversed' })).verification).toBe('conflict');
    // MC-CRITICAL-PAYMENT-AUDIT-013: no status line. The bank's "received" SMS establishes the credit; amount, receiving
    // account and the FT reference must still corroborate, otherwise nothing is recorded.
    const noStatus = validate(receipt({ status: null }));
    expect(noStatus.verification).toBe('corroborated');
    expect(noStatus.reasons).toEqual(['receipt_status_not_printed']);
    expect(validate(receipt({ status: null, amount: '3,200.00', total: '3,205.75' })).verification).toBe('conflict'); // amount differs from the SMS
    expect(validate(receipt({ status: null, receiverAccount: '1****9999' })).verification).not.toBe('corroborated'); // not the merchant account
    expect(validate(receipt({ status: null, reference: null })).verification).toBe('incomplete'); // no FT reference
  });
  it('a missing payer name or timestamp is noted but does not block', () => {
    const v = validate(receipt({ payer: null, date: null }));
    expect(v.verification).toBe('corroborated');
    expect(v.fields.payerName).toBe('KEBEDE BEKELE'); // the bank SMS still prints it
    expect(v.provenance.payerName).toBe('sms');
    expect(v.reasons).toEqual(['transaction_time_unresolved']);
    expect(v.fields.transactionAt).toBeNull();
  });
  it('timing: the reception day or the day before; any other date is a conflict', () => {
    expect(validate(receipt({ date: '10/12/2026, 11:58:12 PM' })).fields.transactionAt).toBe('2026-12-10T20:58:12.000Z');
    expect(validate(receipt({ date: '05/12/2026, 10:00:00 AM' })).reasons).toContain('transaction_date_differs');
  });
  it('a receipt naming another provider, another currency or an outgoing SMS cannot be corroborated', () => {
    expect(validate({ ...receipt(), provider: 'telebirr' }).reasons).toContain('provider_differs');
    expect(validate({ ...receipt(), currency: 'USD' }).reasons).toContain('currency_not_etb');
    expect(validate(receipt(), cbeSms({ verb: 'have transferred' })).verification).not.toBe('corroborated');
  });
});
