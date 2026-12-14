// WO-193 / WO-197: OCR-level benchmark. Each engine gets the fixture bytes only (never the ground truth); afterwards
// its raw text is compared with the ground-truth text (CER, WER) and its fields with the expected fields.
//   node tests/bench/ocr.mjs --engines tesseract-007b,tesseract[,paddle,hybrid] [--sets A,B] [--qa dir] [--out dir]
// Engines:
//   tesseract-007b  the 007B reader, byte for byte from git (baseline; fields only, its text is captured by a hook)
//   tesseract       the current reader, OCR_ENGINE=tesseract
//   paddle          the current reader, OCR_ENGINE=paddle (PaddleOCR sidecar; see paddle/README.md)
//   hybrid          the current reader, OCR_ENGINE=hybrid
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { fictionalDocs, genuineDocs, syntheticDocs } from './datasets.mjs';
import { stressDocs } from './stress.mjs';
import { scoreDoc, summarize } from './score.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const arg = (n, d) => (process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1] : d);
const ENGINES = arg('--engines', 'tesseract-007b,tesseract').split(',');
const SETS = arg('--sets', 'A,B').split(',');
const QA = arg('--qa', 'private-qa/ms-trading-v3');
const OUT = arg('--out', join(here, 'results'));
const BASE_REV = arg('--baseline', '244c962');

/** Levenshtein distance over arrays (characters or words). */
function lev(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}
const norm = (s) => (s ?? '').replace(/\s+/g, ' ').trim();
export function errorRates(got, want) {
  const g = norm(got), w = norm(want);
  const gw = g ? g.split(' ') : [], ww = w ? w.split(' ') : [];
  return { cer: w.length ? lev([...g], [...w]) / [...w].length : null, wer: ww.length ? lev(gw, ww) / ww.length : null };
}

async function baselineReader() {
  const dir = join(here, '.baseline', 'reader');
  mkdirSync(dir, { recursive: true });
  const show = (p) => execFileSync('git', ['show', `${BASE_REV}:${p}`], { encoding: 'utf8' });
  for (const f of ['limits.mjs', 'sniff.mjs']) writeFileSync(join(dir, f), show(`services/receipt-processor/${f}`));
  for (const f of ['index.ts', 'attribution.ts']) writeFileSync(join(dir, f), show(`packages/domain/src/${f}`));
  let src = show('services/receipt-processor/reader.mjs');
  // Bench-only edits to the copy: its own (007B) extractor, and a hook that records each OCR pass's text.
  src = src.replace("await import(pathToFileURL(require.resolve('@mc/domain')).href)", "await import(new URL('./index.ts', import.meta.url).href)");
  src = src.replace('return { text: data.text, words, canvas', '(globalThis.__benchTexts ??= []).push(data.text);\n      return { text: data.text, words, canvas');
  const reqBase = `const require = createRequire(${JSON.stringify(pathToFileURL(join(here, '..', '..', 'services', 'receipt-processor', 'reader.mjs')).href)});`;
  src = src.replace('const require = createRequire(import.meta.url);', reqBase);
  writeFileSync(join(dir, 'reader.mjs'), src);
  const mod = await import(pathToFileURL(join(dir, 'reader.mjs')).href);
  const r = await mod.createReader();
  return {
    async read(bytes) {
      globalThis.__benchTexts = [];
      const res = await r.read(bytes);
      return { ...res, diagnostic: { text: globalThis.__benchTexts[0] ?? null } };
    },
    close: r.close,
  };
}

async function currentReader(engine) {
  process.env.OCR_ENGINE = engine;
  const mod = await import(`../../services/receipt-processor/reader.mjs?engine=${engine}`);
  return mod.createReader({ diagnostics: true, engine });
}

const datasets = {};
if (SETS.includes('A')) datasets.A = await syntheticDocs();
if (SETS.includes('S')) datasets.S = await stressDocs();
if (SETS.includes('B')) datasets.B = (await fictionalDocs(QA)).docs;
if (SETS.includes('C')) datasets.C = genuineDocs(join(QA, '..', 'genuine')).docs;

const report = { generated: new Date().toISOString(), host: { platform: process.platform, cpus: (await import('node:os')).cpus().length }, note: 'Bytes in, fields out; ground truth compared afterwards. A synthetic, B fictional. No genuine receipts (C blocked).', engines: {} };
for (const engine of ENGINES) {
  const t0 = performance.now();
  const reader = engine === 'tesseract-007b' ? await baselineReader() : await currentReader(engine);
  const coldStartMs = Math.round(performance.now() - t0);
  const out = { coldStartMs, sets: {} };
  let first = true;
  for (const [name, docs] of Object.entries(datasets)) {
    const rows = [];
    for (const d of docs) {
      const t1 = performance.now();
      const r = await reader.read(d.bytes);
      const ms = Math.round(performance.now() - t1);
      const fields = r.ok ? r.fields : {};
      const text = r.diagnostic?.text ?? null;
      const rates = text === null || !d.text ? { cer: null, wer: null } : errorRates(text, d.text);
      rows.push({ id: d.id, kind: d.kind, ms, firstRead: first, ok: r.ok, error: r.ok ? undefined : r.error, fields, reasons: r.reasons ?? r.fields?.reasons, passes: r.timingsMs?.ocrPasses, secondEngine: r.diagnostic?.secondEngine ? (r.diagnostic.secondEngineUsed ? 'used' : 'ran') : undefined, ...rates, score: scoreDoc(d, fields, d.exp) });
      first = false;
      process.stdout.write(`${engine.padEnd(15)} ${name} ${d.id.padEnd(14)} ${String(ms).padStart(6)} ms cer=${rates.cer?.toFixed(3) ?? '-'} ${JSON.stringify(fields)}\n`);
    }
    const ocrRows = rows.filter((x) => x.cer !== null);
    const ms = rows.filter((x) => !x.firstRead).map((x) => x.ms).sort((a, b) => a - b);
    const pct = (p) => ms[Math.min(ms.length - 1, Math.floor(p * ms.length))];
    out.sets[name] = {
      summary: summarize(rows),
      latencyMs: { n: ms.length, median: pct(0.5), p95: pct(0.95), max: ms.at(-1) },
      meanCer: ocrRows.length ? ocrRows.reduce((s, x) => s + x.cer, 0) / ocrRows.length : null,
      meanWer: ocrRows.length ? ocrRows.reduce((s, x) => s + x.wer, 0) / ocrRows.length : null,
      secondEngine: { ran: rows.filter((x) => x.secondEngine).length, used: rows.filter((x) => x.secondEngine === 'used').length },
      rows,
    };
  }
  await reader.close();
  report.engines[engine] = out;
}
mkdirSync(OUT, { recursive: true });
const file = join(OUT, `ocr-${ENGINES.join('+')}-${SETS.join('')}.json`);
writeFileSync(file, JSON.stringify(report, null, 2));
for (const [engine, e] of Object.entries(report.engines)) {
  for (const [name, s] of Object.entries(e.sets)) {
    const f = s.summary.fields;
    console.log(`${engine.padEnd(15)} set ${name}: refAuto ${s.summary.referenceAutomatic}/${s.summary.documents} unsafe ${s.summary.unsafe} amount ${JSON.stringify(f.amountMinor)} ref ${JSON.stringify(f.reference)} status ${JSON.stringify(f.status)} CER ${s.meanCer?.toFixed(3)} WER ${s.meanWer?.toFixed(3)} latency ${JSON.stringify(s.latencyMs)} cold ${e.coldStartMs} ms`);
  }
}
console.log('written', file);
