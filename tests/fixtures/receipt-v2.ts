// MC-LIVE-CORRECTIONS-021: FICTIONAL receipt-v2 annotations (the Mistral-led contract) for the fictional OCR texts of 012 and 020.
// No real name, account, balance, link or transaction identifier.
import { CBE_MD, TB_MD, type Ann } from './mistral-012.ts';
import { screen } from './telebirr-020.ts';

export { CBE_MD, TB_MD, screen };
const base: Ann = {
  schema_version: 'receipt-v2', provider: 'unknown', provider_evidence: null, document_kind: 'transfer_receipt', direction: 'outgoing', transaction_status: null,
  reference: null, reference_label: null, currency: null, principal: null, principal_label: null, headline_amount: null, headline_meaning: 'none',
  service_fee: null, vat: null, other_charges: [], charges_complete: false, total_debited: null, total_label: null, account_balance: null,
  payer_name: null, payer_account_suffix: null, recipient_name: null, receiving_account_suffix: null, transaction_date: null, transaction_time: null, date_label: null,
  field_evidence: [], uncertain_fields: [], contradictions: [], embedded_instructions_detected: false,
};
/** The CBE receipt of CBE_MD, read completely. */
export const v2Cbe = (over: Ann = {}): Ann => ({
  ...base, provider: 'cbe', provider_evidence: 'Commercial Bank of Ethiopia', transaction_status: 'Completed', reference: 'FT26SYN0001A', reference_label: 'Reference No. (VAT Invoice No)', currency: 'ETB',
  principal: '3,000.00 ETB', principal_label: 'Transferred Amount', service_fee: '5.00 ETB', vat: '0.75 ETB', charges_complete: true, total_debited: '3,005.75 ETB', total_label: 'Total amount debited from customers account',
  account_balance: '12,345.67 ETB', payer_name: 'KEBEDE BEKELE', payer_account_suffix: '4321', recipient_name: 'SAMPLE MERCHANT TRADING', receiving_account_suffix: '2065',
  transaction_date: '11/12/2026', transaction_time: '11:58:12 AM', date_label: 'Payment Date & Time', ...over,
});
/** The telebirr screen of TB_MD (labelled amount, fee and total). */
export const v2Tb = (over: Ann = {}): Ann => ({
  ...base, document_kind: 'transaction_screen', provider: 'telebirr', provider_evidence: 'telebirr', transaction_status: 'Completed', reference: 'QAS7K2M9PL', reference_label: 'Transaction Number', currency: 'Birr',
  principal: '3,000.00 Birr', principal_label: 'Amount', service_fee: '1.20 Birr', charges_complete: true, total_debited: '3,001.20 Birr', total_label: 'Total Paid Amount',
  recipient_name: 'SAMPLE MERCHANT', receiving_account_suffix: '8269', transaction_date: '15/12/2026', transaction_time: '19:58:21', date_label: 'Transaction Time', ...over,
});
/** The genuine telebirr transfer-success LAYOUT of 020 (screen()): an unlabelled signed headline, one service fee, no total line, logo only. */
export const v2Headline = (over: Ann = {}): Ann => ({
  ...base, document_kind: 'transaction_screen', transaction_status: 'Successful', reference: 'QAH3D5K7M2', reference_label: 'Transaction Number', currency: 'ETB',
  headline_amount: '-3,006.00 (ETB)', headline_meaning: 'total_debited', service_fee: '-6.00 ETB', charges_complete: true,
  recipient_name: 'SAMPLE MERCHANT', transaction_date: '16/12/2026', transaction_time: '15:26:10', date_label: 'Transaction Time', ...over,
});
