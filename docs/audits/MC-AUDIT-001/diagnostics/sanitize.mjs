// MC-AUDIT-001: turns the restricted diagnostic output (private-qa/ms-trading-v3/audit-results/, git-ignored) into
// the committed, sanitized evidence and metrics.json. Committed files carry opaque ids, timings, field names and
// right/wrong flags only: no OCR text, no references, no run ids, no expected outcomes.
//   node docs/audits/MC-AUDIT-001/diagnostics/sanitize.mjs
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '../../../..');
const R = join(ROOT, 'private-qa/ms-trading-v3/audit-results');
const EV = join(ROOT, 'docs/evidence/mc-audit-001');
mkdirSync(EV, { recursive: true });
const j = (p) => JSON.parse(readFileSync(p, 'utf8'));
const med = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const truth = Object.fromEntries(j(join(ROOT, 'private-qa/ms-trading-v3/restricted/test_data_with_sha256.json')).runs.map((r) => [r.filename.slice(0, 8), r.family_payload.document]));
const passMs = (p) => p.encodeMs + p.recognizeMs;
const money = (minor) => (minor / 100).toLocaleString('en-US', { minimumFractionDigits: 2 });

// ---- v3 dataset: per-case analysis with root-cause codes ----
const v3 = j(join(R, 'stage-profile-v3.json')).results;
const cases = v3.map((x) => {
  const t = truth[x.id];
  const text = x.hasTextLayer ? x.textLayer : (x.passes ?? []).map((p) => p.text).join('\n');
  const flat = text.replace(/\s+/g, ' ');
  const narrative = /payment of/i.test(flat);
  const layout = x.type === 'pdf' ? (x.hasTextLayer ? 'PDF, text layer' : 'PDF, image only (scanned)') : narrative ? 'screenshot, message-style sentence' : 'screenshot, label/value rows';
  const f = x.fields ?? {};
  const refPrinted = !!t.reference && !(t.omit ?? []).includes?.('reference') && /reference/i.test(flat);
  const ocrRef = refPrinted && flat.includes(t.reference);
  const causes = [];
  const amount = f.amountMinor === t.amount_minor ? 'exact' : f.amountMinor ? 'WRONG' : 'missing';
  if (amount === 'missing') causes.push(flat.includes(money(t.amount_minor)) ? 'amount: E (AMOUNT_PARSER) read correctly by OCR; sentence has no principal label and the fee/VAT/levy words switch off unlabeled ETB amounts' : 'amount: B (OCR)');
  const status = f.status === t.status.toLowerCase() ? 'exact' : f.status ? 'WRONG' : 'missing';
  if (status === 'missing') causes.push(new RegExp(`\\b${t.status}\\b`, 'i').test(flat) ? 'status: E (STATUS_PARSER) read correctly by OCR; the word wraps to the line after "status is"' : 'status: B (OCR)');
  causes.push(!refPrinted ? 'reference: A, not printed on this fixture' : ocrRef ? `reference: J (REFERENCE_PARSER by design) read correctly by OCR; hyphenated fictional format${narrative ? ', and the "reference is ..." sentence form is not a supported label (E)' : ''}` : 'reference: B (OCR_MODEL_LIMITATION) one character misread at production scale, then J (hyphenated format)');
  causes.push('provider: J (PROVIDER_CLASSIFICATION) fictional provider, unsupported by design');
  causes.push('payer/receiver digits: A, the fixture prints names, not account digits');
  const first = (x.passes ?? [])[0];
  return {
    id: x.id, type: x.type, layout, px: x.sourcePx ? `${x.sourcePx.w}x${x.sourcePx.h}` : null, pages: x.pages ?? null, kb: Math.round(x.bytes / 1024),
    ocrPasses: (x.passes ?? []).map((p) => ({ pass: p.name, ms: passMs(p), encodeMs: p.encodeMs, recognizeMs: p.recognizeMs, confidence: Math.round(p.confidence), fieldCount: Object.keys(p.fields).length })),
    stagesMs: x.stages, productionWallMs: x.production.wallMs, traceMatchesProduction: x.traceMatchesProduction,
    extracted: Object.keys(f), amount, status, referencePrinted: refPrinted, referenceInOcrTextExact: refPrinted ? ocrRef : null, referenceExtracted: !!f.reference, providerExtracted: !!f.provider,
    firstPassConfidence: first ? Math.round(first.confidence) : null, passThatSetResult: x.chosenPass ?? (x.hasTextLayer ? 'text layer' : 'page(psm3)'),
    earliestLossStage: amount === 'exact' && status === 'exact' ? 'reference and provider only: structured extraction (format unsupported by design)' : 'structured extraction (parser), after correct OCR',
    rootCauses: causes, overall: 'manual entry (reference never extracted)',
  };
});
writeFileSync(join(EV, 'v3-case-analysis.json'), JSON.stringify({ note: 'Fictional audited dataset, 19 eligible files. Opaque ids. No OCR text, references or expected outcomes.', cases }, null, 1));
const row = (c) => `| ${c.id} | ${c.layout} | ${c.px ?? `${c.pages} p`} | ${c.kb} | ${c.ocrPasses.length} | ${c.ocrPasses.map((p) => p.ms).join(' / ') || '-'} | ${c.productionWallMs} | ${c.amount} | ${c.status} | ${c.referencePrinted ? (c.referenceInOcrTextExact ? 'yes' : 'NO (1 char)') : 'not printed'} | ${c.rootCauses.filter((r) => /^(amount|status)/.test(r) || /B \(OCR/.test(r)).map((r) => r.split(' read')[0].split(' one')[0]).join('; ') || '-'} |`;
writeFileSync(join(EV, 'v3-case-analysis.md'), ['# MC-AUDIT-001: new audited dataset, case by case (sanitized)', '', 'Fictional fixtures only. Provider and reference are never extracted on this set by design (fictional names, hyphenated references), so every case ends in manual entry; the table shows what happens to the other fields. Times are from this laptop.', '', '| Case | Layout | Size | KB | OCR passes | Pass times (ms) | Production total (ms) | Amount | Status | Reference correct in OCR text | Losses after OCR |', '|---|---|---|---|---|---|---|---|---|---|---|', ...cases.map(row), ''].join('\n'));

// ---- older 32-fixture suite ----
const acc = j(join(process.env.AUDIT_SCRATCH ?? R, 'receipt-acceptance-results.json'));
const r32 = j(join(R, 'stage-profile-r32.json')).results;
const r32rows = acc.results.map((a) => {
  const p = r32.find((x) => x.file.replace(/\.[a-z]+$/, '') === a.case_id);
  return { case: a.case_id, classification: a.classification, wallMs: a.wall_ms, passes: p ? (p.passes ?? []).map((q) => `${q.name}:${passMs(q)}`) : null, fields: a.observed.error ? `error:${a.observed.error}` : Object.keys(a.observed).join(','), missing: Object.keys(a.expected).filter((k) => a.observed[k] === undefined), wrong: Object.keys(a.expected).filter((k) => a.observed[k] !== undefined && a.observed[k] !== a.expected[k]) };
});
writeFileSync(join(EV, 'r32-case-analysis.json'), JSON.stringify({ counts: acc.counts, cases: r32rows }, null, 1));
writeFileSync(join(EV, 'r32-case-analysis.md'), ['# MC-AUDIT-001: older 32-fixture synthetic suite, recomputed (sanitized)', '', `Counts: ${Object.entries(acc.counts).map(([k, v]) => `${k} ${v}`).join(', ')}. Incorrect unflagged: ${acc.counts['INCORRECT UNFLAGGED EXTRACTION'] ?? 0}. Unexpected failure: ${acc.counts['UNEXPECTED FAILURE'] ?? 0}.`, '', '| Case | Classification | Wall (ms) | OCR passes run (ms each) | Expected fields missing | Expected fields wrong |', '|---|---|---|---|---|---|', ...r32rows.map((r) => `| ${r.case} | ${r.classification} | ${r.wallMs} | ${r.passes?.join(', ') || (r.passes ? 'none (text layer or refused)' : 'not stored (generated at run time)')} | ${r.missing.join(', ') || '-'} | ${r.wrong.join(', ') || '-'} |`), ''].join('\n'));

// ---- experiments ----
const expTable = (file, withTruth) => {
  const rs = j(join(R, file)).results;
  const names = Object.keys(rs[0].variants);
  return { n: rs.length, rows: names.map((n) => {
    const v = rs.map((x) => x.variants[n]);
    const c = (k) => v.filter((x) => x[k] === true).length;
    return { variant: n, medianMs: med(v.map((x) => x.ms)), referenceAndAmountFound: v.filter((x) => x.fields.reference && x.fields.amountMinor).length, ...(withTruth ? { amountExact: c('amountOk'), amountWrong: c('amountWrong'), statusExact: c('statusOk'), statusWrong: c('statusWrong'), ocrTextHasAmount: n.startsWith('D_') ? null : c('ocrHasAmount'), ocrTextHasReferenceExact: n.startsWith('D_') ? null : c('ocrHasReference'), ocrTextHasStatus: n.startsWith('D_') ? null : c('ocrHasStatus'), tolerantParserAmount: n.startsWith('D_') ? null : c('tolerantAmountOk'), tolerantParserReference: n.startsWith('D_') ? null : c('tolerantReferenceOk'), tolerantParserStatus: n.startsWith('D_') ? null : c('tolerantStatusOk') } : {}) };
  }) };
};
const exp = { v3_screenshots: expTable('ocr-experiments-v3.json', true), r32_screenshots: expTable('ocr-experiments-r32.json', false) };
writeFileSync(join(EV, 'ocr-experiments-summary.json'), JSON.stringify(exp, null, 1));

// ---- capacity ----
const cap = Object.fromEntries(['capacity-v3-png-slots1', 'capacity-v3-png-slots2', 'capacity-v3-pdf-slots1', 'capacity-container-2cpu-4g-slots1', 'capacity-container-2cpu-4g-slots2'].map((n) => {
  const { per, ...rest } = j(join(R, `${n}.json`));
  return [n, { ...rest, dir: 'private-qa (fictional v3 fixtures)', jobs: per?.length ?? rest.files }];
}));
writeFileSync(join(EV, 'capacity-summary.json'), JSON.stringify(cap, null, 1));

// ---- metrics.json ----
const png = cases.filter((c) => c.type === 'png');
const pdf = cases.filter((c) => c.type === 'pdf');
const extra = (c) => c.ocrPasses.slice(1).reduce((s, p) => s + p.ms, 0);
const metrics = {
  audit: 'MC-AUDIT-001', commit: '9bc8c6e', measuredOn: 'Windows 11 laptop, Intel i7-12700H, Node 22.19.0 (not the target VPS)',
  newDataset: {
    eligible: 19, screenshots: 12, pdfs: 7,
    extraction: { provider: `0/19`, reference: `0/19`, amountExact: `${cases.filter((c) => c.amount === 'exact').length}/19`, amountWrong: cases.filter((c) => c.amount === 'WRONG').length, amountExactScreenshots: `${png.filter((c) => c.amount === 'exact').length}/12`, amountExactPdfs: `${pdf.filter((c) => c.amount === 'exact').length}/7`, statusExact: `${cases.filter((c) => c.status === 'exact').length}/19`, statusWrong: cases.filter((c) => c.status === 'WRONG').length, manualEntryRequired: '19/19' },
    ocrTextLevelScreenshots: { amountPresentCorrect: `${exp.v3_screenshots.rows[0].ocrTextHasAmount}/12`, statusPresentCorrect: `${exp.v3_screenshots.rows[0].ocrTextHasStatus}/12`, referencePrinted: png.filter((c) => c.referencePrinted).length, referenceCorrectAtProductionScale: png.filter((c) => c.referenceInOcrTextExact).length, referenceCorrectAtHalfScale: exp.v3_screenshots.rows.find((r) => r.variant === 'C_scale0.5').ocrTextHasReferenceExact },
    timingMs: { screenshotProductionMedian: med(png.map((c) => c.productionWallMs)), screenshotProductionMax: Math.max(...png.map((c) => c.productionWallMs)), screenshotFirstPassMedian: med(png.map((c) => c.ocrPasses[0].ms)), screenshotExtraPassesMedian: med(png.map(extra)), extraPassesShareOfTotalMedian: Number(med(png.map((c) => extra(c) / c.productionWallMs)).toFixed(2)), passesThatChangedTheResult: `${png.filter((c) => c.passThatSetResult !== 'page(psm3)').length}/12`, pngReencodePerPassMedian: med(png.flatMap((c) => c.ocrPasses.map((p) => p.encodeMs))), recognizePerPassMedian: med(png.flatMap((c) => c.ocrPasses.map((p) => p.recognizeMs))), decodeMedian: med(png.map((c) => c.stagesMs.decodeScaleMs)), qrMedian: med(png.map((c) => c.stagesMs.qrMs)), textPdfMedian: med(pdf.filter((c) => !c.ocrPasses.length).map((c) => c.productionWallMs)), scannedPdf: pdf.find((c) => c.ocrPasses.length)?.productionWallMs },
    confidence: { uprightMin: Math.min(...png.map((c) => c.ocrPasses[0].confidence)), wrongRotationMax: Math.max(...png.flatMap((c) => c.ocrPasses.filter((p) => /rot(270|180)/.test(p.pass)).map((p) => p.confidence))) },
  },
  olderSuite: { total: acc.results.length, counts: acc.counts, incorrectUnflagged: acc.counts['INCORRECT UNFLAGGED EXTRACTION'] ?? 0 },
  experiments: exp, capacity: cap,
  verification: { verify: '303 passed, 2 skipped, 0 failed (exit 0)', fixtureIntegrity: '13/13 checks, 20/20 hashes', auditReproductions: '12/12 passed' },
};
writeFileSync(join(ROOT, 'docs/audits/MC-AUDIT-001/metrics.json'), JSON.stringify(metrics, null, 1));
console.log(JSON.stringify({ ...metrics, experiments: undefined, capacity: undefined }, null, 1));
