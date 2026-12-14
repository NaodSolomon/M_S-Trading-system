// WO-122..124 (006B): synthetic receipt acceptance against the revised test library (R01-R17 extraction layer).
// Generates deterministic fixtures, runs each through the production reader path (isolated child process), compares
// with the manifest and classifies the outcome. Synthetic only: says nothing about genuine receipt accuracy.
//
//   node services/receipt-processor/acceptance.mjs [--out docs/evidence/mc-integration-006b] [--fixtures docs/evidence/receipt-qa/synthetic]
//
// Verification-layer cases (R18-R20) and T01-T09 are covered by the Worker test suite (see the summary).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { createIsolatedReader } from './isolated.mjs';
import { QA_LABEL, imagePdf, profileImage, receiptPdf, textPdf, transformCanvas } from './fixtures.mjs';
import { createCanvas } from '@napi-rs/canvas';

const arg = (n, d) => (process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1] : d);
const OUT = arg('--out', 'docs/evidence/mc-integration-006b');
const FIX = arg('--fixtures', 'docs/evidence/receipt-qa/synthetic');
mkdirSync(OUT, { recursive: true });
mkdirSync(FIX, { recursive: true });

const A = (rows, o = {}) => profileImage({ profile: 'A', rows: [['Provider', 'CBE'], ...rows], ...o });
const B = (rows, o = {}) => profileImage({ profile: 'B', rows: [['Provider', 'telebirr'], ...rows], ...o });

const R01_ROWS = [
  ['Status', 'Completed'],
  ['Reference No', 'FT26SYN1001A'],
  ['Payer', '1000****1234'],
  ['Payment Date', '12 Dec 2026 10:15'],
  ['Transferred Amount', '3,300.00 ETB'],
  ['Service Charge', '1.20 ETB'],
  ['Total Amount Debited', '3,301.20 ETB'],
];
const R02_ROWS = [
  ['Transaction Status', 'Completed'],
  ['Transaction Number', 'TBSYN1002'],
  ['Payer Phone', '2519****5678'],
  ['Payment Date', '12 Dec 2026 11:20'],
  ['Settled Amount', '3,000.00 ETB'],
  ['Service Fee', '0.00 ETB'],
];

/** expected: fields that must be exact; outcome: what a correct system does. store: keep the file in Git. */
const CASES = [
  { id: 'R01-std', provider: 'cbe', fee: 330000, exp: { provider: 'cbe', reference: 'FT26SYN1001A', amountMinor: 330000, status: 'completed', payerSuffix: '1234' }, outcome: 'exact', handling: 'confirm, then pending independent verification; total debit never used', make: () => A(R01_ROWS, { headline: '3,300.00 ETB' }) },
  { id: 'R01-dense', provider: 'cbe', fee: 330000, exp: { provider: 'cbe', reference: 'FT26SYN1001A', amountMinor: 330000, status: 'completed', payerSuffix: '1234' }, outcome: 'exact', handling: 'as R01; uses the library literal labels Principal / Fee / Total debit', make: () => A([['Status', 'Completed'], ['Reference', 'FT26SYN1001A'], ['Payer suffix', '****1234'], ['Date', '12 Dec 2026 10:15'], ['Principal', '3,300.00 ETB'], ['Fee', '1.20 ETB'], ['Total debit', '3,301.20 ETB']], { variant: 'dense', headline: '3,300.00 ETB' }) },
  { id: 'R02-std', provider: 'telebirr', fee: 300000, exp: { provider: 'telebirr', reference: 'TBSYN1002', amountMinor: 300000, status: 'completed', payerSuffix: '5678' }, outcome: 'exact', handling: 'confirm, then pending independent verification', make: () => B(R02_ROWS, { headline: '-3,000.00 ETB' }) },
  { id: 'R02-dense', provider: 'telebirr', fee: 300000, exp: { provider: 'telebirr', reference: 'TBSYN1002', amountMinor: 300000, status: 'completed', payerSuffix: '5678' }, outcome: 'exact', handling: 'as R02, compact layout', make: () => B([['Status', 'Completed'], ['Transaction number', 'TBSYN1002'], ['Payer', '2519****5678'], ['Amount', '3,000.00 ETB'], ['Fee', '0.00 ETB'], ['Date', '12 Dec 2026 11:20']], { variant: 'dense' }) },
  { id: 'R03', provider: 'cbe', fee: 300000, type: 'pdf', exp: { provider: 'cbe', reference: 'FT26SYN1003B', amountMinor: 300000, status: 'completed', payerSuffix: '1234' }, outcome: 'exact', handling: 'native text extraction; principal not total; no auto approval', make: () => textPdf([[QA_LABEL, 'QA Transfer (fictional) - Provider: CBE', 'Status: Completed', 'Reference No: FT26SYN1003B', 'Payer: 1000****1234', 'Transferred Amount: 3,000.00 ETB', 'Service Charge: 0.60 ETB', 'Total Amount Debited: 3,000.60 ETB']]) },
  { id: 'R04', provider: 'telebirr', fee: 330000, type: 'pdf', exp: { provider: 'telebirr', reference: 'TBSYN1004', amountMinor: 330000, status: 'completed', payerSuffix: '5678' }, outcome: 'exact_or_flag', handling: 'OCR fallback on a raster-only PDF; exact or explicit correction', make: async () => imagePdf(await transformCanvas(await B([['Transaction Status', 'Completed'], ['Transaction Number', 'TBSYN1004'], ['Payer Phone', '2519****5678'], ['Settled Amount', '3,300.00 ETB']], { raw: true }), { format: 'jpeg', quality: 85 })) },
  { id: 'R05', provider: 'cbe', fee: 300000, exp: { provider: 'cbe', reference: 'FT26SYN1005A', amountMinor: 290000, status: 'completed', payerSuffix: '1234' }, outcome: 'exact', handling: 'extract 2,900 truthfully; underpayment: no approval, exception path', make: () => A([['Status', 'Completed'], ['Reference No', 'FT26SYN1005A'], ['Payer', '1000****1234'], ['Transferred Amount', '2,900.00 ETB'], ['Service Charge', '0.00 ETB']]) },
  { id: 'R06', provider: 'telebirr', fee: 330000, exp: { provider: 'telebirr', reference: 'TBSYN1006', amountMinor: 350000, status: 'completed', payerSuffix: '5678' }, outcome: 'exact', handling: 'extract 3,500; overpayment: no approval, manual review', make: () => B([['Transaction Status', 'Completed'], ['Transaction Number', 'TBSYN1006'], ['Payer Phone', '2519****5678'], ['Settled Amount', '3,500.00 ETB']]) },
  { id: 'R07', provider: 'cbe', fee: 300000, exp: { provider: 'cbe', reference: 'FT26SYN1007A', amountMinor: 300000, status: 'failed' }, outcome: 'exact', handling: 'never described as successful; no entitlement', make: () => A([['Status', 'Failed'], ['Reference No', 'FT26SYN1007A'], ['Transferred Amount', '3,000.00 ETB']], { status: 'fail' }) },
  { id: 'R08', provider: 'telebirr', fee: 330000, exp: { provider: 'telebirr', reference: 'TBSYN1008', amountMinor: 330000, status: 'pending' }, outcome: 'exact', handling: 'no verified payment; status or manual review', make: () => B([['Transaction Status', 'Pending'], ['Transaction Number', 'TBSYN1008'], ['Settled Amount', '3,300.00 ETB']], { status: 'pending' }) },
  { id: 'R09', provider: 'cbe', fee: 300000, exp: { provider: 'cbe', amountMinor: 300000, status: 'completed' }, absent: ['reference', 'payerSuffix'], outcome: 'fallback', handling: 'never invent a reference or suffix; ask for them', make: () => A([['Status', 'Completed'], ['Transferred Amount', '3,000.00 ETB']]) },
  { id: 'R10', provider: 'telebirr', fee: 300000, exp: { provider: 'telebirr', reference: 'TBSYN0O1010', amountMinor: 300000, status: 'completed' }, outcome: 'exact_or_flag', handling: 'exact or flagged; never a silent O/0 swap', make: () => B([['Transaction Status', 'Completed'], ['Transaction Number', 'TBSYN0O1010'], ['Settled Amount', '3,000.00 ETB']]) },
  { id: 'R11', provider: 'cbe', fee: 330000, exp: { provider: 'cbe', reference: 'FT26SYN1001A', amountMinor: 330000, status: 'completed', payerSuffix: '1234' }, outcome: 'exact_or_fallback', handling: 'R01 at 480 px, JPEG q45: correct or actionable fallback', make: async () => transformCanvas(await A(R01_ROWS, { headline: '3,300.00 ETB', raw: true }), { width: 480, format: 'jpeg', quality: 45 }) },
  { id: 'R12-rot', provider: 'telebirr', fee: 300000, exp: { provider: 'telebirr', reference: 'TBSYN1002', amountMinor: 300000, status: 'completed', payerSuffix: '5678' }, outcome: 'exact_or_fallback', handling: 'rotation may be corrected', make: async () => transformCanvas(await B(R02_ROWS, { headline: '-3,000.00 ETB', raw: true }), { rotate: 90 }) },
  { id: 'R12-crop', provider: 'telebirr', fee: 300000, exp: { provider: 'telebirr', status: 'completed' }, absent: ['reference'], outcome: 'fallback', handling: 'reference cropped out: correction / manual entry', make: async () => transformCanvas(await B([['Transaction Status', 'Completed'], ['Settled Amount', '3,000.00 ETB'], ['Transaction Number', 'TBSYN1002']], { status: null, raw: true }), { cropH: 150 + 130 + 2 * 84 + 60 }) },
  { id: 'R13-24mp', type: 'png', exp: {}, outcome: 'fallback', handling: 'non-financial 24 MP panel: bounded processing, no fields', store: false, make: () => bigPanel(6000, 4000) },
  { id: 'R13-26mp', type: 'png', exp: {}, outcome: 'reject', handling: 'above the 25 MP limit: refused before decode', store: false, make: () => bigPanel(6000, 4334) },
  { id: 'R13-3pages', type: 'pdf', exp: {}, outcome: 'fallback', handling: 'harmless 3-page PDF: read, no fields', make: () => textPdf([[QA_LABEL, 'QA panel page 1 (non-financial)'], [QA_LABEL, 'page 2'], [QA_LABEL, 'page 3']]) },
  { id: 'R13-11pages', type: 'pdf', exp: {}, outcome: 'reject', handling: 'over the 10-page limit: refused as unsupported', make: () => textPdf(Array.from({ length: 11 }, (_, i) => [QA_LABEL, `page ${i + 1}`])) },
  { id: 'R14-text', type: 'txt', exp: {}, outcome: 'reject', handling: 'plain text file: unsupported, manual fallback', make: () => new TextEncoder().encode(`${QA_LABEL}\nReference No: FT26SYN1014A\nAmount: 3,000 ETB\n`) },
  { id: 'R14-corrupt', type: 'pdf', exp: {}, outcome: 'reject', handling: 'corrupted PDF: error, no crash', make: async () => (await receiptPdf({ provider: 'cbe' })).slice(0, 300) },
  { id: 'R14-encrypted', type: 'pdf', exp: {}, outcome: 'reject', handling: 'password-protected PDF: error, no crash', make: () => receiptPdf({ provider: 'cbe', mode: 'encrypted' }) },
  { id: 'R15', provider: 'cbe', fee: 330000, exp: { provider: 'cbe', reference: 'FT26SYN1001A', qrReference: 'FT26SYN1001A', amountMinor: 330000, payerSuffix: '1234' }, outcome: 'exact', handling: 'QR agrees with the text; no network fetch; no approval', make: () => A(R01_ROWS, { qr: 'SYNTHETIC FT26SYN1001A' }) },
  { id: 'R16', provider: 'cbe', fee: 330000, exp: { provider: 'cbe', qrReference: 'FT26SYN1016Z' }, mustFlag: 'conflict', outcome: 'flag', handling: 'text and QR disagree: flagged, no silent choice', make: () => A(R01_ROWS, { qr: 'SYNTHETIC FT26SYN1016Z' }) },
  { id: 'R17', exp: {}, absent: ['reference', 'qrReference'], outcome: 'fallback', handling: 'URL QR is untrusted data: never fetched; no fields from it', make: () => profileImage({ profile: 'C', rows: [['From', 'QA-WALLET'], ['Note', 'QA screen with a link QR']], status: null, qr: 'https://example.invalid/qa-receipt' }) },
  // WO-124 additional PDF / QR cases
  { id: 'P-page2', provider: 'cbe', fee: 300000, type: 'pdf', exp: { provider: 'cbe', reference: 'FT26SYN2002P', amountMinor: 300000 }, outcome: 'exact', handling: 'receipt on page 2 (within the 3-page search)', make: () => textPdf([[QA_LABEL, 'Cover page (no receipt)'], [QA_LABEL, 'Provider: CBE', 'Status: Completed', 'Reference No: FT26SYN2002P', 'Transferred Amount: 3,000.00 ETB']]) },
  { id: 'P-page4', provider: 'cbe', fee: 300000, type: 'pdf', exp: {}, absent: ['reference', 'amountMinor'], outcome: 'fallback', handling: 'receipt on page 4: beyond the 3-page search, so not found (manual entry)', make: () => textPdf([[QA_LABEL, 'p1'], [QA_LABEL, 'p2'], [QA_LABEL, 'p3'], [QA_LABEL, 'Provider: CBE', 'Reference No: FT26SYN2004P', 'Transferred Amount: 3,000.00 ETB']]) },
  { id: 'P-tworefs', provider: 'cbe', fee: 300000, type: 'pdf', exp: { provider: 'cbe', amountMinor: 300000 }, mustFlag: 'conflict', outcome: 'flag', handling: 'two references: must not silently pick one', make: () => textPdf([[QA_LABEL, 'Provider: CBE', 'Status: Completed', 'Reference No: FT26SYN3001A', 'Related reference: FT26SYN3002B', 'Transferred Amount: 3,000.00 ETB']]) },
  { id: 'P-twoamounts', provider: 'cbe', fee: 300000, type: 'pdf', exp: { provider: 'cbe', reference: 'FT26SYN3003C' }, absent: ['amountMinor'], outcome: 'fallback', handling: 'two different labelled amounts: no amount suggested', make: () => textPdf([[QA_LABEL, 'Provider: CBE', 'Reference No: FT26SYN3003C', 'Transferred Amount: 3,000.00 ETB', 'Amount: 3,300.00 ETB']]) },
  { id: 'Q-I1L', provider: 'cbe', fee: 300000, exp: { provider: 'cbe', reference: 'FT26SYN1IL1A', qrReference: 'FT26SYN1IL1A' }, outcome: 'exact', handling: 'I/1/L-confusable reference: the exact QR value wins over noisy OCR, not flagged as conflict', make: () => A([['Status', 'Completed'], ['Reference No', 'FT26SYN1IL1A'], ['Transferred Amount', '3,000.00 ETB']], { qr: 'SYNTHETIC FT26SYN1IL1A' }) },
  { id: 'Q-provider', provider: 'cbe', fee: 300000, exp: { provider: 'cbe' }, mustFlag: 'conflict', outcome: 'flag', handling: 'text says CBE, QR carries a telebirr-style reference: no silent choice of reference', make: () => A([['Status', 'Completed'], ['Reference No', 'FT26SYN4001Q'], ['Transferred Amount', '3,000.00 ETB']], { qr: 'telebirr TBSYN4001Q' }) },
  { id: 'Q-unsupported', provider: 'cbe', fee: 300000, exp: { provider: 'cbe', reference: 'FT26SYN4002Q', amountMinor: 300000 }, absent: ['qrReference'], outcome: 'exact', handling: 'QR with an unsupported payload is ignored', make: () => A([['Status', 'Completed'], ['Reference No', 'FT26SYN4002Q'], ['Transferred Amount', '3,000.00 ETB']], { qr: 'QA-NOT-A-RECEIPT hello' }) },
];

async function bigPanel(w, h) {
  const c = createCanvas(w, h);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = '#7a4b00';
  ctx.font = 'bold 120px sans-serif';
  ctx.fillText(QA_LABEL, 200, 400);
  ctx.fillText('Non-financial QA panel', 200, 600);
  return new Uint8Array(await c.encode('png'));
}

const FLAGS = ['conflict', 'uncertain'];
function classify(c, r) {
  if (!r.ok) {
    if (c.outcome === 'reject') return 'REJECTED AS EXPECTED';
    if (/fallback/.test(c.outcome)) return 'SAFE FALLBACK';
    return 'UNEXPECTED FAILURE';
  }
  const f = r.fields ?? {};
  if (c.outcome === 'reject') return 'UNEXPECTED FAILURE'; // should have been refused
  const flagged = FLAGS.some((k) => f[k]);
  const wrong = Object.entries(c.exp).filter(([k, v]) => f[k] !== undefined && f[k] !== v).map(([k]) => k);
  for (const k of c.absent ?? []) if (f[k] !== undefined) wrong.push(k);
  const missing = Object.entries(c.exp).filter(([k]) => f[k] === undefined).map(([k]) => k);
  if (c.mustFlag && !f[c.mustFlag]) return 'INCORRECT UNFLAGGED EXTRACTION';
  if (wrong.length) return flagged ? 'FLAGGED FOR CUSTOMER CORRECTION' : 'INCORRECT UNFLAGGED EXTRACTION';
  if (flagged) return 'FLAGGED FOR CUSTOMER CORRECTION';
  if (missing.length) return 'SAFE FALLBACK';
  return c.outcome === 'fallback' ? 'SAFE FALLBACK' : 'EXACT EXTRACTION';
}

const ext = { png: 'png', jpeg: 'jpg', pdf: 'pdf', txt: 'txt' };
const sniffType = (b) => (b[0] === 0x89 ? 'png' : b[0] === 0xff ? 'jpeg' : b[0] === 0x25 ? 'pdf' : 'txt');
const reader = createIsolatedReader({});
const manifest = [];
const results = [];
for (const c of CASES) {
  const bytes = await c.make();
  const type = sniffType(bytes);
  const file = `${c.id}.${ext[type]}`;
  if (c.store !== false) writeFileSync(join(FIX, file), bytes);
  manifest.push({ case_id: c.id, filename: c.store === false ? `(generated at run time, ${(bytes.length / 1024).toFixed(0)} KB, not stored)` : file, file_type: type, provenance: 'synthetic, programmatic (fixtures.mjs)', provider: c.provider ?? null, enrollment_fee_minor: c.fee ?? null, expected: c.exp, expected_absent: c.absent ?? [], expected_outcome: c.outcome, expected_financial_handling: c.handling, synthetic: true });
  const t0 = performance.now();
  let r;
  try {
    r = await reader.read(bytes);
  } catch (e) {
    r = { ok: false, error: `exception:${e?.name}` };
  }
  const ms = Math.round(performance.now() - t0);
  const cls = classify(c, r);
  results.push({ case_id: c.id, classification: cls, observed: r.ok ? r.fields : { error: r.error }, expected: c.exp, wall_ms: ms, reader_ms: r.timingsMs?.total ?? null });
  console.log(`${c.id.padEnd(14)} ${cls.padEnd(32)} ${String(ms).padStart(6)} ms  ${JSON.stringify(r.ok ? r.fields : { error: r.error })}`);
}
await reader.close();
const counts = results.reduce((m, r) => ((m[r.classification] = (m[r.classification] ?? 0) + 1), m), {});
writeFileSync(join(OUT, 'receipt-fixture-manifest.json'), JSON.stringify({ generated: new Date().toISOString(), note: 'Synthetic fixtures only. Not proof of payment. Genuine CBE/telebirr accuracy is not measured here.', cases: manifest }, null, 2));
writeFileSync(join(OUT, 'receipt-acceptance-results.json'), JSON.stringify({ generated: new Date().toISOString(), engine: 'tesseract.js eng model + pdf.js text layer + jsQR (production isolated reader)', counts, results }, null, 2));
console.log(JSON.stringify(counts));
