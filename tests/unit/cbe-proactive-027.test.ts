// MC-CBE-PROACTIVE-ENRICHMENT-027: the founder's five required JSON fields (pure cross-validation) and the reference-label check of
// the Mistral-led contract. Fictional fixtures only.
import { describe, expect, it } from 'vitest';
import { crossValidate, parseMerchantSms, type CbeReceiptFacts } from '@mc/domain';
// @ts-expect-error untyped .mjs
import { markdownText } from '../../services/receipt-processor/extraction.mjs';
// @ts-expect-error untyped .mjs
import { contractFields } from '../../services/receipt-processor/contract.mjs';
// @ts-expect-error untyped .mjs
import { retryAfterAskedMs } from '../../services/receipt-processor/mistral.mjs';
import { MERCHANT_SUFFIX, cbeSms } from '../fixtures/cbe-enrichment.ts';
import { CBE_MD, TB_MD, v2Cbe, v2Tb } from '../fixtures/receipt-v2.ts';

const RECEIVED = '2026-12-11T08:59:30.000Z';
const FIVE: CbeReceiptFacts = { provider: 'cbe', reference: 'FT26SYN0001A', amountMinor: 315000, currency: 'ETB', status: 'completed', occurredAt: '11/12/2026 11:58:12', receiverSuffix: MERCHANT_SUFFIX };
const json = (r: CbeReceiptFacts, sms = cbeSms()) => crossValidate(parseMerchantSms(sms, 'cbe'), RECEIVED, r, MERCHANT_SUFFIX, { json: true });
const page = (r: CbeReceiptFacts) => crossValidate(parseMerchantSms(cbeSms(), 'cbe'), RECEIVED, r, MERCHANT_SUFFIX);
const without = (k: keyof CbeReceiptFacts) => Object.fromEntries(Object.entries(FIVE).filter(([x]) => x !== k)) as CbeReceiptFacts;

describe('027 five required fields of the official transaction JSON', () => {
  it('all five present and agreeing with the merchant SMS: corroborated', () => {
    expect(json(FIVE)).toMatchObject({ verification: 'corroborated', fields: { reference: 'FT26SYN0001A', amountMinor: 315000, currency: 'ETB', receiverSuffix: MERCHANT_SUFFIX } });
  });
  it('each required field missing or wrong: no corroboration', () => {
    expect(json(without('reference'))).toMatchObject({ verification: 'incomplete' });
    expect(json(without('amountMinor'))).toMatchObject({ verification: 'incomplete' });
    expect(json(without('currency')).reasons).toContain('receipt_currency_missing');
    expect(json(without('status')).reasons).toContain('receipt_status_missing');
    expect(json(without('occurredAt')).reasons).toContain('transaction_time_unresolved');
    expect(json({ ...FIVE, occurredAt: 'yesterday' }).verification).toBe('incomplete');
    expect(json({ ...FIVE, currency: 'USD' }).verification).toBe('ineligible');
    expect(json({ ...FIVE, status: 'reversed' }).verification).toBe('conflict');
    expect(json({ ...FIVE, amountMinor: 300000 }).verification).toBe('conflict'); // the SMS says 3,150.00
    expect(json({ ...FIVE, occurredAt: '01/12/2026 11:58:12' }).verification).toBe('conflict'); // outside the window
    expect(json({ ...FIVE, reference: 'V2SYNTHETICTOKEN0001' }).verification).toBe('incomplete'); // a link token is never the FT
  });
  it('account fields are supporting: printed by the SMS only, or a different holder name, still corroborate; a different account does not', () => {
    expect(json(without('receiverSuffix'))).toMatchObject({ verification: 'corroborated', fields: { receiverSuffix: MERCHANT_SUFFIX } });
    expect(json({ ...FIVE, recipientName: 'S MERCHANT TRDG' }).verification).toBe('corroborated');
    expect(json({ ...FIVE, receiverSuffix: '9999' })).toMatchObject({ verification: 'conflict' });
    // Neither the SMS nor the JSON prints the account: corroborated WITHOUT an account (allocation then needs the phone association).
    const noAccount = cbeSms().replace(/ to your account 1\*+\d{4}/, '');
    expect(json(without('receiverSuffix'), noAccount)).toMatchObject({ verification: 'corroborated', fields: { receiverSuffix: null } });
    expect(json(without('receiverSuffix'), noAccount).reasons).toContain('receiving_account_not_printed');
  });
  it('a debit (outgoing) SMS is never eligible, whatever the JSON says', () => {
    expect(json(FIVE, cbeSms({ verb: 'have transferred' })).verification).not.toBe('corroborated');
  });
  it('page/PDF sources keep the pre-027 rules (status optional, printed account required)', () => {
    expect(page(without('status')).verification).toBe('corroborated');
    expect(page(without('status')).reasons).toContain('receipt_status_not_printed');
  });
});

describe('027 reference labels (Mistral-led contract)', () => {
  const read = (ann: Record<string, unknown>, text: string) => contractFields(ann, markdownText([{ markdown: text }]));
  it('provider-specific aliases (English and Amharic) keep the exact reference', () => {
    for (const label of ['Transaction ID', 'Transaction Number', 'Transaction No', 'Transaction Reference', 'Transaction Reference Number', 'Reference Number', 'Ref No', 'FT Reference', 'የግብይት መለያ ቁጥር']) {
      const r = read(v2Tb({ reference_label: label }), TB_MD.replace('Transaction Number', label));
      expect([label, r.fields?.reference ?? r.reference, r.fields?.uncertain ?? r.uncertain]).toEqual([label, 'QAS7K2M9PL', undefined]);
    }
    expect(read(v2Cbe(), CBE_MD).fields?.reference ?? read(v2Cbe(), CBE_MD).reference).toBe('FT26SYN0001A'); // "Reference No. (VAT Invoice No)"
  });
  it('a label naming another identifier marks the value uncertain (the customer is asked for the reference); nothing is repaired', () => {
    for (const label of ['Merchant ID', 'Receipt No', 'Phone Number', 'Order Number', 'Account Number', 'የደረሰኝ ቁጥር']) {
      const r = read(v2Tb({ reference_label: label }), TB_MD.replace('Transaction Number', label));
      const f = r.fields ?? r;
      expect([label, f.uncertain]).toEqual([label, true]);
    }
  });
});

describe('027 Retry-After is honoured, never shortened', () => {
  it('seconds, HTTP dates and missing values', () => {
    expect(retryAfterAskedMs('30', 0)).toBe(30_000);
    expect(retryAfterAskedMs(new Date(60_000).toUTCString(), 0)).toBe(60_000);
    expect(retryAfterAskedMs(null, 0)).toBe(1_000);
    expect(retryAfterAskedMs('soon', 0)).toBe(1_000);
  });
});
