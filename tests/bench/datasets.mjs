// MC-INTEGRATION-007C (WO-184): the three receipt datasets, kept apart.
//  A  synthetic regression fixtures (the 32 cases, generated; ground truth = the text the generator drew)
//  B  audited fictional LAB BANK / LAB WALLET fixtures (private-qa, 19 eligible; the held specimen is never loaded)
//  C  authorized genuine CBE / telebirr receipts (private-qa/genuine; none exist yet -> reported as blocked)
// Ground truth never reaches the reader: the benchmark gives the reader bytes only and compares afterwards.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { CASES } from '../../services/receipt-processor/cases.mjs';
import { recorder } from '../../services/receipt-processor/fixtures.mjs';

const require = createRequire(import.meta.url);
const pdfjs = await import(pathToFileURL(join(dirname(require.resolve('pdfjs-dist/package.json')), 'legacy/build/pdf.mjs')).href);

const FIELDS = ['provider', 'reference', 'amountMinor', 'status', 'payerSuffix'];

/** Dataset A. `exp` = what a correct extractor returns from the perfect text; `absent` = must not be returned. */
export async function syntheticDocs() {
  const docs = [];
  for (const c of CASES) {
    recorder.lines = [];
    recorder.qr = null;
    const bytes = await c.make();
    let lines = recorder.lines;
    const qr = recorder.qr;
    recorder.lines = null;
    if (c.outcome === 'reject') continue; // refused before reading: no parser-level ground truth
    if (c.id === 'R12-crop') lines = lines.filter((l) => !/^(Settled Amount|Transaction Number|Fictional QA screen)/.test(l)); // cropped away
    // The reader searches 3 pages; the parser itself sees whatever text it is given.
    const exp = Object.fromEntries(Object.entries(c.exp).filter(([k]) => FIELDS.includes(k) || k === 'qrReference'));
    const parserExp = c.id === 'P-page4' ? { provider: 'cbe', reference: 'FT26SYN2004P', amountMinor: 300000 } : exp;
    docs.push({ dataset: 'A', id: c.id, bytes, text: lines.join('\n'), qr, exp, parserExp, absent: c.id === 'P-page4' ? [] : c.absent ?? [], mustFlag: c.mustFlag, outcome: c.outcome, kind: c.type === 'pdf' ? 'pdf' : 'image' });
  }
  return docs;
}

async function pdfText(bytes) {
  const task = pdfjs.getDocument({ data: new Uint8Array(bytes), verbosity: 0 });
  const pdf = await task.promise;
  let text = '';
  for (let p = 1; p <= Math.min(pdf.numPages, 3); p++) {
    const { items } = await (await pdf.getPage(p)).getTextContent();
    text += items.map((i) => (i.str ?? '') + (i.hasEOL ? '\n' : ' ')).join('') + '\n';
  }
  await task.destroy();
  return text;
}

const sha256 = (b) => createHash('sha256').update(b).digest('hex');

/**
 * Dataset B. Ground truth is the visual transcription in ground-truth/fictional-ground-truth.json (or the PDF text
 * layer). The restricted manifest is read for file hashes only, never for expected fields.
 * Fictional providers are unsupported and their references (hyphenated, non-production) must NOT be accepted:
 * the correct result is no provider, no reference, the printed amount and status.
 */
export async function fictionalDocs(root) {
  const gtFile = join(root, 'ground-truth', 'fictional-ground-truth.json');
  if (!existsSync(gtFile)) return { docs: [], blocked: `missing ${gtFile}` };
  const gt = JSON.parse(readFileSync(gtFile, 'utf8'));
  const manifest = JSON.parse(readFileSync(join(root, 'restricted', 'test_data_with_sha256.json'), 'utf8'));
  const hashes = new Map(manifest.runs.map((r) => [r.filename, r.sha256]));
  const inputs = readdirSync(join(root, 'inputs'));
  const docs = [];
  for (const d of gt.docs) {
    const file = inputs.find((f) => f.startsWith(d.id));
    if (!file) throw new Error(`fixture ${d.id} not in inputs/`);
    const bytes = readFileSync(join(root, 'inputs', file));
    if (hashes.get(file) !== sha256(bytes)) throw new Error(`hash mismatch for ${d.id}`);
    const text = d.pdfText ? await pdfText(bytes) : d.text;
    const exp = { amountMinor: d.amountMinor, status: d.status };
    docs.push({ dataset: 'B', id: d.id, bytes: new Uint8Array(bytes), text, qr: null, exp, parserExp: exp, absent: ['provider', 'reference'], printedReference: d.printedReference, feeMinor: d.feeMinor, totalMinor: d.totalMinor, direction: d.direction, kind: d.kind, dark: !!d.dark });
  }
  return { docs, blocked: null };
}

/** Dataset C: authorized genuine receipts with a ground-truth.json, kept outside Git. None exist yet. */
export function genuineDocs(root) {
  const gtFile = join(root, 'ground-truth.json');
  if (!existsSync(gtFile)) return { docs: [], blocked: 'no authorized genuine CBE / telebirr receipts supplied (WO-184, WO-157)' };
  const gt = JSON.parse(readFileSync(gtFile, 'utf8'));
  return {
    docs: gt.docs.map((d) => ({ dataset: 'C', id: d.id, partition: d.partition, bytes: new Uint8Array(readFileSync(join(root, d.file))), text: d.text, qr: d.qr ?? null, exp: d.expected, parserExp: d.expected, absent: d.absent ?? [], kind: d.kind })),
    blocked: null,
  };
}
