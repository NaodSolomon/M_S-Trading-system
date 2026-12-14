// WO-185 / WO-192: parser-only benchmark. Perfect (ground-truth) text goes straight to the structured extractor, no
// OCR, so parser defects are measured apart from OCR defects. Compares the 007B extractor (read from git, never
// edited) with the current one, on identical documents.
//   node tests/bench/parser.mjs [--qa private-qa/ms-trading-v3] [--genuine private-qa/genuine] [--out dir]
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { fictionalDocs, genuineDocs, syntheticDocs } from './datasets.mjs';
import { stressDocs } from './stress.mjs';
import { scoreDoc, summarize } from './score.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const arg = (n, d) => (process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1] : d);
const QA = arg('--qa', 'private-qa/ms-trading-v3');
const GENUINE = arg('--genuine', 'private-qa/genuine');
const OUT = arg('--out', join(here, 'results'));
const BASE_REV = arg('--baseline', '244c962');

// The 007B extractor, byte for byte from git, and the 007B text+QR combination (reader.mjs combine at 244c962).
const baseDir = join(here, '.baseline');
mkdirSync(baseDir, { recursive: true });
for (const f of ['index.ts', 'attribution.ts']) writeFileSync(join(baseDir, f), execFileSync('git', ['show', `${BASE_REV}:packages/domain/src/${f}`], { encoding: 'utf8' }));
const old = await import(pathToFileURL(join(baseDir, 'index.ts')).href);
const confusable = (ref) => ref.replace(/O/g, '0').replace(/[IL]/g, '1');
function before(text, qr) {
  const fromText = old.extractReceiptDetails(text ?? '');
  const fromQr = qr ? old.extractReceiptDetails(String(qr).slice(0, 2000)) : {};
  const fields = { ...fromText };
  if (fromQr.reference) {
    fields.qrReference = fromQr.reference;
    if (fromText.reference && confusable(fromText.reference) !== confusable(fromQr.reference)) fields.conflict = true;
    else fields.reference = fromQr.reference;
  }
  fields.provider ??= fromQr.provider;
  if (new Set(((text ?? '').match(/\bFT(?=[A-Z0-9]{0,9}\d)[A-Z0-9]{10}(?![A-Z])/g) ?? []).map(confusable)).size > 1) fields.conflict = true;
  if (fromQr.provider && fromText.provider && fromQr.provider !== fromText.provider) fields.conflict = true;
  return fields;
}
const { combine: after } = await import('../../services/receipt-processor/reader.mjs');

const A = await syntheticDocs();
const B = await fictionalDocs(QA);
const C = genuineDocs(GENUINE);
const sets = { A, S: await stressDocs(), B: B.docs, C: C.docs };
const report = { generated: new Date().toISOString(), baseline: BASE_REV, note: 'Parser-only: perfect text, no OCR. A synthetic, B fictional, C genuine.', blocked: { B: B.blocked, C: C.blocked }, sets: {} };
for (const [name, docs] of Object.entries(sets)) {
  const rows = { before: [], after: [] };
  for (const d of docs) {
    for (const [label, fn] of [['before', before], ['after', after]]) {
      const fields = fn(d.text, d.qr);
      rows[label].push({ id: d.id, fields, score: scoreDoc(d, fields) });
    }
  }
  report.sets[name] = { before: summarize(rows.before), after: summarize(rows.after), rows };
}
mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, 'parser-ground-truth.json'), JSON.stringify(report, null, 2));
for (const [name, s] of Object.entries(report.sets)) {
  console.log(`\n== dataset ${name}: ${s.before.documents} documents${report.blocked[name] ? ` (blocked: ${report.blocked[name]})` : ''}`);
  for (const label of ['before', 'after']) console.log(label.padEnd(7), JSON.stringify({ refAuto: s[label].referenceAutomatic, unsafe: s[label].unsafe, mustFlagMissed: s[label].mustFlagMissed, ...s[label].fields }));
  for (let i = 0; i < s.rows.before.length; i++) {
    const b = s.rows.before[i], a = s.rows.after[i];
    const bad = (r) => Object.entries(r.score).filter(([, v]) => typeof v === 'string' && !/^correct|n\/a/.test(v)).map(([k, v]) => `${k}:${v}`).join(' ');
    if (bad(b) || bad(a)) console.log(`  ${b.id.padEnd(14)} before[${bad(b)}]  after[${bad(a)}]`);
  }
}
