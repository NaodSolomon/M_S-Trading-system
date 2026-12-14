// Receipt text extraction against SYNTHETIC fixtures (tests/fixtures/receipts: invented layouts and values).
// Genuine CBE/telebirr layouts are unverified: no real evidence files exist yet.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { extractReceiptDetails, extractReceiptHints, RECEIPT_TEXT_MAX } from '@mc/domain';

const fixture = (name: string) =>
  readFileSync(join(import.meta.dirname, '..', 'fixtures', 'receipts', name), 'utf8')
    .split('\n')
    .filter((l) => !l.startsWith('#'))
    .join('\n');

describe('receipt extraction: synthetic full receipts', () => {
  it.each([
    [
      'cbe-mobile-screenshot.txt',
      { provider: 'cbe', reference: 'FT26345K7Q2M', amountMinor: 10000, currency: 'ETB', status: 'successful', occurredAt: '12/11/2026, 10:41:07 AM', payerSuffix: '4821', receiverSuffix: '7390' },
    ],
    ['cbe-mobile-screenshot-noisy.txt', { provider: 'cbe', reference: 'FT26345K7Q2M', amountMinor: 10000, currency: 'ETB', payerSuffix: '4821', receiverSuffix: '7390' }],
    [
      'cbe-pdf-text.txt',
      { provider: 'cbe', reference: 'FT26335AB12C', amountMinor: 110000, currency: 'ETB', occurredAt: '12/1/2026, 3:15:00 PM', payerSuffix: '5512', receiverSuffix: '0087' },
    ],
    ['cbe-pdf-text-noisy.txt', { provider: 'cbe', reference: 'FT26335AB12C', amountMinor: 110000, currency: 'ETB', status: 'completed' }],
    [
      'telebirr-merchant.txt',
      { provider: 'telebirr', reference: 'DL47XK2P9Q', amountMinor: 275000, currency: 'ETB', status: 'successful', occurredAt: '2026-12-10 18:22:05', payerSuffix: '0471' },
    ],
    ['telebirr-merchant-noisy.txt', { provider: 'telebirr', reference: 'DL47XK2P9Q', amountMinor: 275000, currency: 'ETB' }],
  ])('%s', (name, expected) => {
    expect(extractReceiptDetails(fixture(name))).toEqual(expected);
  });

  it('never returns names, balances, totals or fees', () => {
    for (const name of ['cbe-mobile-screenshot.txt', 'cbe-pdf-text.txt', 'telebirr-merchant.txt']) {
      const out = JSON.stringify(extractReceiptDetails(fixture(name)));
      for (const banned of ['HANNA', 'TESTPAYER', 'TESTPAYEE', 'MEKDES', 'TRADING', 'PAYMENTS', '1234567', '10061', '110120', '276375', '50123456']) {
        expect(out).not.toContain(banned);
      }
    }
  });

  it('gives no amount when only totals, fees or balances are labeled', () => {
    expect(extractReceiptDetails(fixture('cbe-columns-split.txt')).amountMinor).toBeUndefined();
    expect(extractReceiptHints('CBE\nTotal Amount Debited 100.61 ETB\nService Charge 0.50 ETB\nVAT 0.08 ETB').amountMinor).toBeUndefined();
    expect(extractReceiptHints('Available Balance: 5,000.00 ETB').amountMinor).toBeUndefined();
    expect(extractReceiptHints('Disaster risk levy 0.03 ETB\n12.00 ETB').amountMinor).toBeUndefined();
  });

  it('gives no amount when principal candidates disagree', () => {
    expect(extractReceiptHints('Amount 100.00 ETB\nTransferred amount 200.00 ETB').amountMinor).toBeUndefined();
  });

  it('"Principal" is a principal label; fee, VAT and total-debit lines beside it still never count (006C)', () => {
    const text = 'Principal 3,000.00 ETB\nService fee 1.00 ETB\nVAT 0.15 ETB\nLevy 0.05 ETB\nTotal debit 3,001.20 ETB';
    expect(extractReceiptHints(text).amountMinor).toBe(300000);
    expect(extractReceiptHints('Settled principal 3,298.80 ETB\nTotal debit 3,300.00 ETB').amountMinor).toBe(329880);
    expect(extractReceiptHints('Total debit 3,001.20 ETB\nService fee 1.00 ETB').amountMinor).toBeUndefined();
  });

  it('takes the principal value from a line that OCR merged with a fee column', () => {
    expect(extractReceiptHints('Transferred amount 100.00 ETB Total amount debited 100.61 ETB').amountMinor).toBe(10000);
  });
});

describe('receipt extraction: QR / short text', () => {
  it('bare FT reference (provider left to the user)', () => {
    expect(extractReceiptDetails('FT26345K7Q2M')).toEqual({ reference: 'FT26345K7Q2M' });
  });
  it('verification-style URL: FT reference followed by account digits (shape reported by third parties, unverified)', () => {
    expect(extractReceiptHints('https://apps.cbe.com.et:100/?id=FT26345K7Q2M12345678')).toEqual({ provider: 'cbe', reference: 'FT26345K7Q2M' });
  });
  it('opaque receipt-link token yields no reference', () => {
    expect(extractReceiptHints('https://mbreciept.cbe.com.et/v2-AbC123xyz789')).toEqual({ provider: 'cbe' });
  });
  it('CBE transfer to a telebirr wallet stays CBE when an FT reference is present', () => {
    expect(extractReceiptHints('Commercial Bank of Ethiopia\nTransfer to telebirr wallet\nTransferred amount 500.00 ETB\nFT26001ABC12').provider).toBe('cbe');
  });
  it('requires a digit in a labeled reference (transfer reasons are not references)', () => {
    expect(extractReceiptHints('Reference: schoolfees\nAmount 100 ETB').reference).toBeUndefined();
  });
  it('ignores the O/0 fix outside numbers and keeps whole-birr amounts exact', () => {
    expect(extractReceiptHints('You have paid 3,3O0.00 Birr').amountMinor).toBe(330000);
    expect(extractReceiptHints('Amount 1,100 ETB').amountMinor).toBe(110000);
  });
  it('stays fast and bounded on large hostile input', () => {
    const big = `${'****'.repeat(3000)}1234 ${'1, '.repeat(3000)} ETB ${'Amount\n'.repeat(2000)}`;
    const t0 = Date.now();
    extractReceiptDetails(big);
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(RECEIPT_TEXT_MAX).toBe(20_000);
  });
  it('SEC-01: no catastrophic backtracking on long runs of mask characters, digits, separators or labels', () => {
    for (const hostile of ['x'.repeat(20_000), 'X*'.repeat(10_000), '*'.repeat(20_000), `${'1'.repeat(19_999)}a`, '1,'.repeat(10_000), 'Amount '.repeat(3_000), `From ${'x9'.repeat(9_000)}`, 'Ref: '.repeat(4_000)]) {
      const t0 = Date.now();
      extractReceiptDetails(hostile);
      expect(Date.now() - t0, hostile.slice(0, 12)).toBeLessThan(500);
    }
  });
  it('account suffixes: masked and long plain numbers still found, short or unmasked ones not', () => {
    expect(extractReceiptDetails('From: 1000****1234\nTo: 9** *** 5678').payerSuffix).toBe('1234');
    expect(extractReceiptDetails('From: 1000****1234\nTo: 9** *** 5678').receiverSuffix).toBe('5678');
    expect(extractReceiptDetails('Payer account 1000123412345678').payerSuffix).toBe('5678');
    expect(extractReceiptDetails('Payer account 1234567').payerSuffix).toBeUndefined();
    expect(extractReceiptDetails('Payer account x1234').payerSuffix).toBeUndefined();
  });

  it('007A: sentence receipts (amount, wrapped status, "reference is X"); fees never count; hyphenated references never truncated', () => {
    const sentence = 'Dear Customer, an OUTGOING\npayment of ETB 3,300.00 has been\nmade to the merchant. The\ntransaction reference is\nTBSYN12345 and the status is\nCOMPLETED. A service fee of\nETB 1.00, VAT of ETB 0.15 and a levy\nof ETB 0.05 were applied. The total debit is\n3,301.20 ETB.';
    expect(extractReceiptDetails(sentence)).toMatchObject({ amountMinor: 330000, status: 'completed', reference: 'TBSYN12345' });
    expect(extractReceiptDetails('Your transaction number is TBSYN12345. You have transferred ETB 3,000.00.')).toMatchObject({ reference: 'TBSYN12345', amountMinor: 300000 });
    // Fee, VAT, levy and total-debit sentences alone give no amount; a fee phrased "payment of service fee" is still a fee.
    expect(extractReceiptDetails('A service fee of ETB 1.00 and VAT of ETB 0.15 were applied. The total debit is 3,301.20 ETB.').amountMinor).toBeUndefined();
    expect(extractReceiptDetails('Payment of service fee ETB 5.00').amountMinor).toBeUndefined();
    // Two different principal amounts: none.
    expect(extractReceiptDetails('A payment of ETB 3,000.00 has been made. Amount 3,300.00 ETB').amountMinor).toBeUndefined();
    // A hyphenated value is not cut into a shorter, different reference; fictional QA formats stay unsupported.
    expect(extractReceiptDetails('Reference ABC123-45\nAmount 3,000.00 ETB').reference).toBeUndefined();
    expect(extractReceiptDetails('The transaction reference is QA-B-C14-S and the status is FAILED.')).toMatchObject({ status: 'failed' });
    expect(extractReceiptDetails('The transaction reference is QA-B-C14-S and the status is FAILED.').reference).toBeUndefined();
    // Unchanged forms.
    expect(extractReceiptDetails('Status Completed\nReference No FT26SYN1001A')).toMatchObject({ status: 'completed', reference: 'FT26SYN1001A' });
    expect(extractReceiptDetails('Status island').status).toBeUndefined();
  });
});
