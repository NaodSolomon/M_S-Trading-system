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
import { CASES, classify } from './cases.mjs';

const arg = (n, d) => (process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1] : d);
const OUT = arg('--out', 'docs/evidence/mc-integration-006b');
const FIX = arg('--fixtures', 'docs/evidence/receipt-qa/synthetic');
mkdirSync(OUT, { recursive: true });
mkdirSync(FIX, { recursive: true });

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
writeFileSync(join(OUT, 'receipt-acceptance-results.json'), JSON.stringify({ generated: new Date().toISOString(), engine: `OCR_ENGINE=${process.env.OCR_ENGINE ?? 'tesseract'} (tesseract.js eng model; PaddleOCR in paddle/hybrid) + pdf.js text layer + jsQR (production isolated reader)`, counts, results }, null, 2));
console.log(JSON.stringify(counts));
