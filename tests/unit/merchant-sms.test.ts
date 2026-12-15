// MC-FINAL-SMS-006: genuine-structure CBE and Telebirr SMS parsing and the three-field comparison. SANITIZED FICTIONAL text only:
// no real names, references, balances or receipt links.
import { describe, expect, it } from 'vitest';
import { compareEvidence, namesMatch, normalizeName, parseMerchantSms, parsePrintedDate, type ClaimEvidence, type SmsEvidence } from '@mc/domain';

export const CBE = 'Dear Abebe, You have received ETB 3,150.00 from 1*****4321 (KEBEDE BEKELE) to your account 1*****2065. Your current balance is ETB 99,999.50. Thank you for banking with CBE. Receipt: https://example.invalid/receipt/FT26URLTRAP1 Feedback: https://example.invalid/feedback';
export const TELEBIRR = 'Dear Abebe, You have received ETB 3,000.00 from Kebede Bekele (2519****1234) 4455 on 15/12/2026 14:05:33. Transaction number DLA1B2C3D4. Your current E-Money Account balance is ETB 7,500.00. Thank you for using telebirr.';

describe('CBE incoming SMS', () => {
  const x = parseMerchantSms(CBE, 'cbe');
  it('extracts the principal amount, payer name, payer suffix and receiving suffix', () => {
    expect(x).toMatchObject({ provider: 'cbe', direction: 'incoming', amountMinor: 315000, payerName: 'KEBEDE BEKELE', payerSuffix: '4321', receiverSuffix: '2065' });
  });
  it('ignores the balance and both links; invents no reference and no date (the receipt link is never read)', () => {
    expect(x.amountMinor).not.toBe(9999950);
    expect(x.reference).toBeNull();
    expect(x.printedDateTime).toBeNull();
  });
  it('an outgoing or mixed message is not an incoming payment', () => {
    expect(parseMerchantSms('Dear Abebe, You have sent ETB 100.00 to 1*****2065 (X Y).', 'cbe').direction).toBe('outgoing');
    expect(parseMerchantSms('You have received ETB 900.00 and sent ETB 100.00', 'cbe').direction).toBeNull();
  });
});

describe('Telebirr incoming SMS', () => {
  const x = parseMerchantSms(TELEBIRR, 'telebirr');
  it('extracts amount, payer name, payer phone suffix, transaction time and the number; ignores the balance and the extra numeric field', () => {
    expect(x).toMatchObject({ provider: 'telebirr', direction: 'incoming', amountMinor: 300000, payerName: 'Kebede Bekele', payerSuffix: '1234', reference: 'DLA1B2C3D4' });
    expect(x.printedDateTime).toBe('15/12/2026 14:05:33');
    expect(x.amountMinor).not.toBe(750000);
  });
  it('never infers a receiving account (the sender id 127 says nothing about which account was paid)', () => expect(x.receiverSuffix).toBeNull());
});

describe('dates', () => {
  it('Addis calendar dates; an ambiguous day/month reading is flagged, never silently chosen', () => {
    expect(parsePrintedDate('15/12/2026 14:05')).toEqual({ dates: ['2026-12-15'], ambiguous: false });
    expect(parsePrintedDate('05/12/2026')).toEqual({ dates: ['2026-12-05', '2026-05-12'], ambiguous: true });
    expect(parsePrintedDate('2026-12-15 08:00:00')).toEqual({ dates: ['2026-12-15'], ambiguous: false });
    expect(parsePrintedDate('31/02/2026')).toBeNull();
    expect(parsePrintedDate('not a date')).toBeNull();
  });
});

describe('payer names', () => {
  it('capitalization, whitespace, punctuation and Unicode form do not matter; English and Amharic', () => {
    expect(namesMatch('KEBEDE  BEKELE ', 'kebede bekele')).toBe(true);
    expect(namesMatch('Kebede-Bekele.', 'Kebede Bekele')).toBe(true);
    expect(namesMatch('ከበደ  በቀለ', 'ከበደ በቀለ')).toBe(true);
    expect(namesMatch('Café Owner', 'Café Owner')).toBe(true);
  });
  it('abbreviations, reordering, different or missing names are never resolved', () => {
    expect(namesMatch('Kebede B.', 'Kebede Bekele')).toBe(false);
    expect(namesMatch('Bekele Kebede', 'Kebede Bekele')).toBe(false);
    expect(namesMatch('Kebede Bekele', 'Kebede Bekele Tadesse')).toBe(false);
    expect(namesMatch(null, 'Kebede Bekele')).toBe(false);
    expect(namesMatch('', '')).toBe(false);
    expect(normalizeName('12 34')).toBeNull();
  });
});

describe('three-field comparison', () => {
  const claim: ClaimEvidence = { provider: 'cbe', priceMinor: 315000, receiptAmountMinor: 315000, receiptDate: parsePrintedDate('11/12/2026 11:58'), receiptPayerName: 'Kebede Bekele' };
  const sms = (o: Partial<SmsEvidence> = {}): SmsEvidence => ({ provider: 'cbe', direction: 'incoming', amountMinor: 315000, payerName: 'KEBEDE BEKELE', receiverSuffix: '2065', dateKind: 'reception', date: { dates: ['2026-12-11'], ambiguous: false }, receivedAtIso: '2026-12-11T09:00:00.000Z', ...o });
  const run = (c: Partial<ClaimEvidence> = {}, s: Partial<SmsEvidence> = {}, suffix: string | null = '2065') => compareEvidence({ ...claim, ...c }, sms(s), suffix);

  it('matches on amount, date and payer name (and the configured receiving account when printed)', () => expect(run().verdict).toBe('match'));
  it('a different principal amount, either side, is a conflict', () => {
    expect(run({}, { amountMinor: 300000 }).reasons).toContain('sms_amount_differs_from_price');
    expect(run({ receiptAmountMinor: 330000 }).reasons).toContain('receipt_amount_differs_from_price');
    expect(run({}, { amountMinor: 3150 }).verdict).toBe('conflict'); // never a float or a unit slip
  });
  it('a different date is a conflict; a reception just after midnight for the previous day is uncertain, not a match', () => {
    expect(run({ receiptDate: parsePrintedDate('10/12/2026') }).reasons).toContain('date_differs');
    const near = run({ receiptDate: parsePrintedDate('10/12/2026 23:58') }, { date: { dates: ['2026-12-11'], ambiguous: false }, receivedAtIso: '2026-12-10T21:20:00.000Z' }); // 00:20 Addis
    expect(near.verdict).toBe('incomplete');
    expect(near.reasons).toContain('date_near_midnight');
  });
  it('an ambiguous day/month format is never a match', () => {
    const r = run({ receiptDate: parsePrintedDate('05/12/2026') }, { dateKind: 'transaction', date: parsePrintedDate('05/12/2026') });
    expect(r.verdict).toBe('incomplete');
    expect(r.reasons).toContain('date_format_ambiguous');
  });
  it('a different payer name is a conflict; capitalization and spacing are not', () => {
    expect(run({ receiptPayerName: 'Tadesse Alemu' }).reasons).toContain('payer_name_differs');
    expect(run({ receiptPayerName: '  kebede   BEKELE' }).verdict).toBe('match');
  });
  it('a missing receipt name, receipt date or SMS name is incomplete, never a guess', () => {
    expect(run({ receiptPayerName: null }).verdict).toBe('incomplete');
    expect(run({ receiptDate: null }).verdict).toBe('incomplete');
    expect(run({}, { payerName: null }).verdict).toBe('incomplete');
  });
  it('the wrong receiving account is a conflict; an absent one is not invented (Telebirr)', () => {
    expect(run({}, { receiverSuffix: '9999' }).reasons).toContain('receiving_account_differs');
    expect(run({ provider: 'telebirr' }, { provider: 'telebirr', receiverSuffix: null, dateKind: 'transaction' }, '8269').verdict).toBe('match');
  });
  it('providers must agree and the SMS must be an incoming payment', () => {
    expect(run({ provider: 'telebirr' }).reasons).toContain('provider_mismatch');
    expect(run({}, { direction: 'outgoing' }).reasons).toContain('not_incoming');
  });
});
