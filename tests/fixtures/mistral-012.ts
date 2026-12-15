// MC-FINAL-RELEASE-012: FICTIONAL Mistral OCR replies (markdown + annotation) for a CBE receipt and a telebirr screen.
// No real name, account, balance, link or transaction identifier.
/** A fictional CBE receipt as Mistral's OCR markdown: FT reference, receipt number, invoice id, charges, total, balance, link. */
export const CBE_MD = [
  '## Commercial Bank of Ethiopia',
  '| Payer | KEBEDE BEKELE |',
  '| Account | 1****4321 |',
  '| Receiver | SAMPLE MERCHANT TRADING |',
  '| Account | 1****2065 |',
  '| Payment Date & Time | 11/12/2026, 11:58:12 AM |',
  '| Reference No. (VAT Invoice No) | FT26SYN0001A |',
  '| Receipt No | RC26SYN00042 |',
  '| Invoice ID | INV26SYN0099 |',
  '| Transfer Status | Completed |',
  '| Transferred Amount | 3,000.00 ETB |',
  '| Commission or Service Charge | 5.00 ETB |',
  '| 15% VAT on Commission | 0.75 ETB |',
  '| Total amount debited from customers account | 3,005.75 ETB |',
  '| Current Balance | 12,345.67 ETB |',
  'https://mbreciept.cbe.com.et/v2-SYNTHETICTOKEN0001',
].join('\n');
export type Ann = Record<string, unknown>;
export const cbeAnn = (over: Ann = {}): Ann => ({
  schema_version: 'receipt-v1', provider: 'cbe', provider_evidence: 'Commercial Bank of Ethiopia', document_type: 'transfer_receipt', stated_status: 'Completed', source_page_count: 1,
  reference: 'FT26SYN0001A', reference_label: 'Reference No. (VAT Invoice No)', reference_visible_text: 'FT26SYN0001A', transaction_date: '11/12/2026', transaction_time: '11:58:12 AM', date_label: 'Payment Date & Time', currency: 'ETB',
  principal_amount: '3,000.00 ETB', principal_label: 'Transferred Amount', service_fee: '5.00 ETB', vat: '0.75 ETB', levy: null, total_debit: '3,005.75 ETB', other_charges: [],
  payer_name: 'KEBEDE BEKELE', payer_account_suffix: '4321', receiver_name: 'SAMPLE MERCHANT TRADING', receiver_account_suffix: '2065', source_page: 0,
  supporting_text: [], missing_fields: [], contradictory_fields: [], ambiguous_characters: [], warnings: [], embedded_instructions_detected: false, ...over,
});
/** A fictional telebirr transaction screen. */
export const TB_MD = ['telebirr', 'Transaction information', 'Transaction Number: QAS7K2M9PL', 'Transaction Time: 15/12/2026 19:58:21', 'Paid to: SAMPLE MERCHANT (2519****8269)', 'Payer: QA Sample Payer', 'Amount: 3,000.00 Birr', 'Service Fee: 1.20 Birr', 'Total Paid Amount: 3,001.20 Birr', 'Transaction Status: Completed'].join('\n');
export const tbAnn = (over: Ann = {}): Ann => ({
  ...cbeAnn(), provider: 'telebirr', provider_evidence: 'telebirr', document_type: 'transaction_screen', reference: 'QAS7K2M9PL', reference_label: 'Transaction Number', reference_visible_text: 'Transaction Number: QAS7K2M9PL',
  transaction_date: '15/12/2026', transaction_time: '19:58:21', date_label: 'Transaction Time', currency: 'Birr', principal_amount: '3,000.00 Birr', principal_label: 'Amount', service_fee: '1.20 Birr', vat: null, total_debit: '3,001.20 Birr',
  payer_name: null, payer_account_suffix: null, receiver_name: 'SAMPLE MERCHANT', receiver_account_suffix: '8269', ...over,
});
