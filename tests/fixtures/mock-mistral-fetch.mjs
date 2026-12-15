/* global Response */
// TEST-ONLY preload (node --import): answers requests to api.mistral.ai with canned, fictional replies so the standalone
// benchmark can be run end to end without a key, a network or a bill (007F WO-007F-02). Nothing else is intercepted.
// MOCK_MISTRAL_MODE: ok (1 page reported) | nopages (no usage_info) | auth (HTTP 401) | timeout (request times out)
const mode = process.env.MOCK_MISTRAL_MODE ?? 'ok';
const real = globalThis.fetch;
const MD = [
  'SYNTHETIC TEST FIXTURE - NOT A RECEIPT',
  'Commercial Bank of Ethiopia',
  'Status: Completed',
  'Payment Date: 11/12/2026 10:15',
  'Reference No: FT26SYN0001A',
  'Transferred Amount: 3,000.00 ETB',
  'Receiver: ****9876',
].join('\n');
const ANNOTATION = {
  schema_version: 'receipt-v1', provider: 'cbe', provider_evidence: 'Commercial Bank of Ethiopia', document_type: 'transfer_receipt', stated_status: 'Completed', source_page_count: 1,
  reference: 'FT26SYN0001A', reference_label: 'Reference No', reference_visible_text: 'Reference No: FT26SYN0001A', transaction_date: '11/12/2026', transaction_time: '10:15', date_label: 'Payment Date', currency: 'ETB',
  principal_amount: '3,000.00 ETB', principal_label: 'Transferred Amount', service_fee: null, vat: null, levy: null, total_debit: null, other_charges: [],
  payer_name: null, payer_account_suffix: null, receiver_name: null, receiver_account_suffix: '9876', source_page: 0,
  supporting_text: [], missing_fields: [], contradictory_fields: [], ambiguous_characters: [], warnings: [], embedded_instructions_detected: false,
};
globalThis.fetch = async (url, init) => {
  if (new URL(String(url)).hostname !== 'api.mistral.ai') return real(url, init);
  if (mode === 'auth') return new Response('{"message":"Unauthorized"}', { status: 401, headers: { 'content-type': 'application/json' } });
  if (mode === 'timeout') throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
  const reply = { model: 'mistral-ocr-4-1', pages: [{ index: 0, markdown: MD }], document_annotation: JSON.stringify(ANNOTATION), ...(mode === 'nopages' ? {} : { usage_info: { pages_processed: 1, doc_size_bytes: 1000 } }) };
  return new Response(JSON.stringify(reply), { status: 200, headers: { 'content-type': 'application/json' } });
};
