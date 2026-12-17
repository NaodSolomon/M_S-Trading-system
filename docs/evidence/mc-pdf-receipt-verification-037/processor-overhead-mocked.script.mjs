/* global TextEncoder, Response */
// MC-037 processor-side timing with Mistral MOCKED (0 ms provider latency): measures only our own overhead per job.
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
const R = new URL('../../../services/receipt-processor/', import.meta.url).href;
const { pdfPageCount } = await import(R + 'sniff.mjs');
const { createMistralOcr, CONTRACTS } = await import(R + 'mistral.mjs');
const { createRoutedReader, noLocalEngine } = await import(R + 'routed.mjs');
// usage: node processor-overhead-mocked.script.mjs <native CBE pdf> <image-only telebirr pdf> <screenshot jpeg>  (private files, never in the repository)
const [a, b, c] = process.argv.slice(2);
const files = { cbe_native_pdf: a, telebirr_image_pdf: b, screenshot_jpeg: c };
const big = new Uint8Array(10 * 1024 * 1024); big.set(new TextEncoder().encode('%PDF-1.4\n')); // 10 MB worst case, no page objects
const stats = (xs) => { const s = [...xs].sort((a, b) => a - b); return { n: s.length, p50: +s[Math.floor((s.length - 1) / 2)].toFixed(2), p95: +s[Math.ceil(0.95 * s.length) - 1].toFixed(2), max: +s.at(-1).toFixed(2) }; };
const time = (fn, n) => { const xs = []; for (let i = 0; i < n; i++) { const t = performance.now(); fn(); xs.push(performance.now() - t); } return stats(xs); };
const out = { pageCountMs: {}, routerOverheadMs: {} };
for (const [k, f] of Object.entries(files)) if (k.endsWith('pdf')) out.pageCountMs[k] = time(() => pdfPageCount(new Uint8Array(readFileSync(f))), 50);
out.pageCountMs.synthetic_10MB = time(() => pdfPageCount(big), 20);
// fictional annotation/markdown (not the sample's values); the contract checks run on it each time
const ann = JSON.stringify({ schema_version: 'receipt-v2', provider: 'telebirr', provider_evidence: 'telebirr', document_kind: 'payment_invoice', direction: 'outgoing', transaction_status: 'Completed', reference: 'QAG3O3IIK1', reference_label: 'Invoice No.', currency: 'Birr', principal: '3,000 Birr', principal_label: 'Settled Amount', headline_amount: null, headline_meaning: 'none', service_fee: '5.22 Birr', vat: '0.78 Birr', other_charges: [], charges_complete: true, total_debited: '3,006 Birr', total_label: 'Total Paid Amount', account_balance: null, payer_name: null, payer_account_suffix: null, recipient_name: null, receiving_account_suffix: '8269', transaction_date: '15-12-2026', transaction_time: '10:21:07', date_label: 'Payment date', field_evidence: [], uncertain_fields: [], contradictions: [], embedded_instructions_detected: false });
const md = 'telebirr Transaction information\n| Invoice No. | Payment date | Settled Amount |\n| QAG3O3IIK1 | 15-12-2026 10:21:07 | 3,000 Birr |\n| Service fee | 5.22 Birr |\n| Service fee VAT | 0.78 Birr |\n| Total Paid Amount | 3,006 Birr |\nCredited party account no 2519****8269\ntransaction status Completed';
for (const [k, f] of Object.entries(files)) {
  const bytes = new Uint8Array(readFileSync(f));
  const xs = [];
  for (let i = 0; i < 40; i++) {
    const managed = createMistralOcr({ apiKey: 'k-NOT-REAL-0123456789', contract: CONTRACTS.mistral, fetchImpl: async () => new Response(JSON.stringify({ pages: [{ index: 0, markdown: md }], usage_info: { pages_processed: 1 }, document_annotation: ann }), { status: 200 }) });
    const r = createRoutedReader({ local: noLocalEngine(), managed, fallback: 'none', mode: 'mistral' }); // fresh: no cache hit
    const t = performance.now(); await r.read(bytes); xs.push(performance.now() - t);
  }
  out.routerOverheadMs[k] = { bytes: bytes.length, ...stats(xs) };
}
console.log(JSON.stringify({ environment: `local Windows dev machine, node ${process.version}, Mistral mocked (0 ms), single process`, ...out }, null, 2));
