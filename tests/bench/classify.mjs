// MC-INTEGRATION-007C WO-183: assign every receipt that did not end in an automatic, correct reference to a pipeline
// stage, by comparing the OCR run with the parser-only run on the same document (perfect text, no OCR).
//   node tests/bench/classify.mjs --parser tests/bench/results/parser-ground-truth.json --ocr <ocr-*.json> [--ocr ...] [--out file.json] [--summary file.json]
// --ocr [label=]<file>[#engine] takes one engine from a file under a new name (runs reuse engine names).
// --summary writes the per-engine accuracy, latency and fallback summary used as benchmark evidence.
// Output: ids, scores and reason codes only (no receipt text, no field values).
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

export const CATEGORIES = {
  1: 'file transport',
  2: 'file decoding',
  3: 'native PDF extraction',
  4: 'OCR character recognition',
  5: 'OCR text ordering',
  6: 'provider identification',
  7: 'structured field extraction',
  8: 'reference-validation rejection',
  9: 'conflicting evidence',
  10: 'Worker result handling',
};

/** Categories for one OCR row, given the parser-only row of the same document (or undefined). */
export function classify(row, parserRow) {
  const out = new Set();
  const reasons = row.reasons ?? [];
  const s = row.score ?? {};
  const nothingExpected = s.reference === 'n/a' || s.reference === 'correct_absent';
  if (!row.ok) {
    if (['malformed', 'unsupported', 'too_large'].includes(row.error)) out.add(2);
    else if (!nothingExpected) out.add(4);
    return [...out];
  }
  if (s.referenceAutomatic) return [...out];
  if (s.provider === 'missing' || s.provider === 'wrong' || s.provider === 'wrong_flagged') out.add(6);
  const parserCan = parserRow?.score?.referenceAutomatic === true;
  if (reasons.includes('reference_conflict') || row.fields?.conflict) out.add(9);
  if (reasons.includes('reference_unsupported_format')) out.add(8);
  if (s.reference === 'correct_flagged') out.add(8); // read correctly, held by the re-read check
  if (s.reference === 'wrong_flagged' || s.reference === 'wrong') out.add(4);
  if (s.reference === 'missing') out.add(parserCan ? (row.kind === 'pdf' && row.passes === 0 ? 3 : 45) : 7);
  return [...out];
}

const label = (c) => (c === 45 ? 'OCR characters or reading order' : CATEGORIES[c]);

if (process.argv[1]?.endsWith('classify.mjs')) {
  const { values } = parseArgs({ options: { parser: { type: 'string' }, ocr: { type: 'string', multiple: true }, out: { type: 'string' }, summary: { type: 'string' } } });
  const parser = JSON.parse(readFileSync(values.parser, 'utf8'));
  const report = { note: 'WO-183 per-document failure classes. Success = automatic, correct reference. 45 = OCR characters or reading order (not separable without the text).', categories: CATEGORIES, engines: {} };
  const summary = { parserOnPerfectText: {}, engines: {} };
  for (const [set, p] of Object.entries(parser.sets)) summary.parserOnPerfectText[set] = Object.fromEntries(['before', 'after'].map((k) => [k, { documents: p[k]?.documents ?? 0, referenceAutomatic: p[k]?.referenceAutomatic ?? 0, unsafe: p[k]?.unsafe ?? 0 }]));
  for (const spec of values.ocr ?? []) {
    const [, rename, file, only] = /^(?:([\w.+-]+)=)?(.+?)(?:#([\w.+-]+))?$/.exec(spec);
    const ocr = JSON.parse(readFileSync(file, 'utf8'));
    for (const [name, e] of Object.entries(ocr.engines)) {
      if (only && name !== only) continue;
      const engine = rename ?? name;
      for (const [set, data] of Object.entries(e.sets)) {
        const pRows = new Map((parser.sets[set]?.rows?.after ?? []).map((r) => [r.id, r]));
        const docs = data.rows.map((r) => {
          const auto = !!r.score?.referenceAutomatic;
          const parserAuto = !!pRows.get(r.id)?.score?.referenceAutomatic;
          // expected: the parser falls back on perfect text too (no reference, unsupported format, conflict): by design.
          const none = r.score?.reference === 'n/a' || r.score?.reference === 'correct_absent'; // ground truth: no usable reference
          const outcome = auto ? 'automatic' : parserAuto && !none ? 'avoidable_fallback' : 'expected_fallback';
          return { id: r.id, kind: r.kind, outcome, reference: r.score?.reference, reasons: r.reasons ?? [], classes: classify(r, pRows.get(r.id)).map(label), ...(r.secondEngine ? { secondEngine: r.secondEngine } : {}) };
        });
        const tally = (o) => {
          const c = {};
          for (const d of docs.filter((x) => x.outcome === o)) for (const k of d.classes.length ? d.classes : ['no usable reference on the receipt (by design)']) c[k] = (c[k] ?? 0) + 1;
          return c;
        };
        const n = (o) => docs.filter((d) => d.outcome === o).length;
        const res = { documents: docs.length, automatic: n('automatic'), parserCeiling: docs.filter((d) => d.outcome !== 'expected_fallback').length /* reference expected and the parser gets it from perfect text */, avoidable: { n: n('avoidable_fallback'), by: tally('avoidable_fallback') }, expected: { n: n('expected_fallback'), by: tally('expected_fallback') }, docs };
        (report.engines[engine] ??= {})[set] = res;
        const { fields, ...counts } = data.summary;
        const round = (x) => (typeof x === 'number' ? +x.toFixed(3) : x);
        ((summary.engines[engine] ??= { coldStartMs: e.coldStartMs, sets: {} }).sets[set] = {
          documents: counts.documents, referenceAutomaticCorrect: counts.referenceAutomatic, unsafe: counts.unsafe, mustFlagMissed: counts.mustFlagMissed,
          ...fields, meanCer: round(data.meanCer), meanWer: round(data.meanWer), latencyMs: data.latencyMs, ...(data.secondEngine ? { secondEngine: data.secondEngine } : {}),
          perfectTextCeiling: res.parserCeiling, avoidableFallbacks: res.avoidable, byDesignFallbacks: res.expected,
        });
        console.log(`${engine.padEnd(14)} ${set}: auto ${res.automatic}/${res.documents} (perfect-text ceiling ${res.parserCeiling}) avoidable ${res.avoidable.n} ${JSON.stringify(res.avoidable.by)} | expected ${res.expected.n} ${JSON.stringify(res.expected.by)}`);
      }
    }
  }
  if (values.out) writeFileSync(values.out, JSON.stringify(report, null, 2));
  if (values.summary) writeFileSync(values.summary, JSON.stringify(summary, null, 2));
}
